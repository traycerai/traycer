import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  botsListState,
  bot,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  setShowArchived,
  thread,
  OWNER,
} from "./task-panel-bots-list-test-fixture";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useRoleChangeStore } from "@/lib/chat-role-change/role-change-store";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
beforeEach(() => {
  resetBotsListBeforeEach();
  useRoleChangeStore.setState(useRoleChangeStore.getInitialState(), true);
});

afterEach(() => {
  cleanupBotsListAfterEach();
});

describe("threads under workers in the Bots panel", () => {
  it("lists an unwritten thread once as a thread row after the bots", () => {
    botsListState.starters = { "worker-thread": OWNER };
    const worker = chatProjection("worker-1", {
      title: "Worker one",
      userId: OWNER,
      chatKind: "agent",
      parentId: "bot-1",
      hostId: "worker-host",
    });
    const child = {
      ...thread("worker-thread", "worker-1", 2),
      hostId: "thread-host",
      firstMessageAt: null,
    };
    mountBotsList([
      bot("bot-1", 3),
      worker,
      child,
      { ...thread("unwritten-bot-thread", "bot-1", 1), firstMessageAt: null },
    ]);

    expect(screen.getAllByTestId("task-panel-thread-row")).toHaveLength(1);
    expect(
      screen
        .getByTestId("task-panel-thread-row")
        .getAttribute("data-sidebar-node-id"),
    ).toBe("worker-thread");
    expect(screen.queryByTestId("task-panel-bot-row")).not.toBeNull();
    expect(screen.getByTestId("task-panel-thread-row").textContent).toContain(
      "Thread worker-thread",
    );
    expect(
      screen
        .getByTestId("task-panel-bot-row")
        .compareDocumentPosition(screen.getByTestId("task-panel-thread-row")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("follows My threads and All threads and puts archived worker threads under Archived", () => {
    botsListState.starters = {
      "my-worker-thread": OWNER,
      "other-thread": "other",
    };
    setShowArchived(true);
    mountBotsList([
      chatProjection("worker-1", {
        title: "Worker one",
        userId: OWNER,
        chatKind: "agent",
        hostId: "worker-host",
      }),
      { ...thread("my-worker-thread", "worker-1", 4), firstMessageAt: null },
      { ...thread("other-thread", "worker-1", 3), firstMessageAt: 1 },
      {
        ...thread("archived-worker-thread", "worker-1", 2),
        archivedAt: 10,
        firstMessageAt: null,
      },
    ]);

    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .map((row) => row.getAttribute("data-sidebar-node-id")),
    ).toEqual(["my-worker-thread"]);
    expect(
      screen
        .getByTestId("task-panel-archived-thread-row")
        .getAttribute("data-chat-id"),
    ).toBe("archived-worker-thread");

    act(() => {
      useTaskPanelStore.getState().setThreadFilter(botsListState.tabId, "all");
    });

    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .map((row) => row.getAttribute("data-sidebar-node-id")),
    ).toEqual(["my-worker-thread", "other-thread"]);
  });

  it("keeps a worker thread after the worker is archived and puts it under a bot when its role returns", () => {
    setShowArchived(true);
    mountBotsList([
      {
        ...chatProjection("worker-1", {
          title: "Worker one",
          userId: OWNER,
          chatKind: "agent",
          hostId: "worker-host",
        }),
        archivedAt: 10,
      },
      { ...thread("worker-thread", "worker-1", 4), firstMessageAt: 1 },
    ]);

    expect(screen.getAllByTestId("task-panel-thread-row")).toHaveLength(1);
    expect(screen.queryByTestId("task-panel-bot-row")).toBeNull();
    expect(screen.queryByTestId("task-panel-archived-thread-row")).toBeNull();

    cleanupBotsListAfterEach();
    resetBotsListBeforeEach();
    mountBotsList([
      bot("worker-1", 3),
      { ...thread("worker-thread", "worker-1", 4), firstMessageAt: 1 },
    ]);

    expect(screen.getAllByTestId("task-panel-thread-row")).toHaveLength(1);
    expect(
      screen.getByTestId("task-panel-bot-row").getAttribute("data-chat-id"),
    ).toBe("worker-1");
    expect(
      screen
        .getByTestId("task-panel-thread-row")
        .getAttribute("data-sidebar-node-id"),
    ).toBe("worker-thread");
  });

  it("does not list a worker thread whose owner differs from the worker", () => {
    mountBotsList([
      bot("bot-1", 3),
      chatProjection("worker-1", {
        title: "Worker one",
        userId: OWNER,
        chatKind: "agent",
        parentId: "bot-1",
        hostId: "worker-host",
      }),
      {
        ...thread("other-owner-thread", "worker-1", 2),
        userId: "other-owner",
      },
    ]);

    expect(screen.queryByTestId("task-panel-thread-row")).toBeNull();
    expect(screen.getAllByTestId("task-panel-bot-row")).toHaveLength(1);
  });

  it("adds no thread section when no thread is under a worker", () => {
    mountBotsList([
      bot("bot-1", 3),
      chatProjection("worker-1", {
        title: "Worker one",
        userId: OWNER,
        chatKind: "agent",
        parentId: "bot-1",
        hostId: "worker-host",
      }),
    ]);

    expect(screen.queryByTestId("task-panel-thread-row")).toBeNull();
    expect(screen.queryByTestId("task-panel-archived-thread-row")).toBeNull();
    expect(screen.getAllByTestId("task-panel-bot-row")).toHaveLength(1);
  });
});
