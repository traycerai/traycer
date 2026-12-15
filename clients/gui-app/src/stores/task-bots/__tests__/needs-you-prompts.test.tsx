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
      { epicId: "epic-kids", chatId: "chat-1", reason: "approval" },
    ]);

    setRequests(session, []);
    expect(result.current).toEqual([]);
  });
});
