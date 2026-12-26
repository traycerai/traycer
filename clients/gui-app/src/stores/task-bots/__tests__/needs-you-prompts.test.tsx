import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { permissionRequest } from "@/stores/chats/__tests__/request-test-support";
import {
  holdSession,
  setRequests,
} from "@/components/chat/__tests__/child-request-support";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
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
});
