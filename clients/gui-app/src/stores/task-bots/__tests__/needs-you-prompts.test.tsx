import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { permissionRequest } from "@/stores/chats/__tests__/request-test-support";
import {
  EPIC,
  holdSession,
  requestRow,
  seedRows,
  setRequests,
} from "@/components/chat/__tests__/child-request-support";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { setBotServiceNeeds } from "@/stores/task-bots/bot-service-needs-store";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  useHostNotificationsStore.getState().reset();
  setBotServiceNeeds("task", []);
});

describe("useNeedsYouPrompts", () => {
  it("prompts for a live session's open permission request as an approval and clears when it settles", () => {
    const session = holdSession("chat-1", "host-a", [
      permissionRequest("req-1", {}),
    ]);
    const { result } = renderHook(() => useNeedsYouPrompts(null));
    expect(result.current).toEqual([
      {
        epicId: "epic-kids",
        chatId: "chat-1",
        reason: "approval",
        workerBotId: null,
      },
    ]);

    setRequests(session, []);
    expect(result.current).toEqual([]);
  });

  it("shares task prompt subscriptions and reads session changes after all readers unmount", () => {
    const session = holdSession("chat-1", "host-a", [
      permissionRequest("req-1", {}),
    ]);
    const firstReader = renderHook(() => useNeedsYouPrompts("epic-kids"));
    const secondReader = renderHook(() => useNeedsYouPrompts("epic-kids"));
    const otherTaskRenders = { current: 0 };
    const otherTaskReader = renderHook(() => {
      otherTaskRenders.current += 1;
      return useNeedsYouPrompts("epic-other");
    });

    const sharedPrompts = firstReader.result.current;
    expect(sharedPrompts).toEqual([
      {
        epicId: "epic-kids",
        chatId: "chat-1",
        reason: "approval",
        workerBotId: null,
      },
    ]);
    expect(secondReader.result.current).toBe(sharedPrompts);
    const otherTaskPrompts = otherTaskReader.result.current;
    expect(otherTaskPrompts).toEqual([]);
    expect(otherTaskRenders.current).toBe(1);

    setRequests(session, []);

    expect(firstReader.result.current).toEqual([]);
    expect(secondReader.result.current).toBe(firstReader.result.current);
    expect(otherTaskReader.result.current).toBe(otherTaskPrompts);
    expect(otherTaskRenders.current).toBe(1);

    firstReader.unmount();
    secondReader.unmount();
    otherTaskReader.unmount();
    setRequests(session, [permissionRequest("req-2", {})]);

    const lateReader = renderHook(() => useNeedsYouPrompts("epic-kids"));
    expect(lateReader.result.current).toEqual([
      {
        epicId: "epic-kids",
        chatId: "chat-1",
        reason: "approval",
        workerBotId: null,
      },
    ]);
  });

  it("keeps a bot that can't answer while its chat is live and waits on nothing", () => {
    holdSession("chat-1", "host-a", []);
    seedRows([
      requestRow({
        chatId: "chat-1",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
      botServiceEntry({
        epicId: EPIC,
        chatId: "chat-1",
        updatedAt: 10,
        stop: { cause: "credits", account: null },
      }),
    ]);

    const { result } = renderHook(() => useNeedsYouPrompts(EPIC));

    expect(result.current.map((prompt) => prompt.reason)).toEqual(["credits"]);
  });

  it("holds what a service keeps a task's bots out for, in that task alone", () => {
    const needs = [
      {
        epicId: "task",
        chatId: "bot-1",
        provider: "slack",
        reason: "permissions",
      },
      {
        epicId: "task",
        chatId: "bot-2",
        provider: "slack",
        reason: "removed",
      },
    ] as const;
    const task = renderHook(() => useNeedsYouPrompts("task"));
    const other = renderHook(() => useNeedsYouPrompts("epic-other"));

    act(() => {
      setBotServiceNeeds("task", needs);
    });
    expect(task.result.current).toEqual(
      needs.map((need) => ({ ...need, workerBotId: null })),
    );
    expect(other.result.current).toEqual([]);

    act(() => {
      setBotServiceNeeds("task", []);
    });
    expect(task.result.current).toEqual([]);
  });
});
