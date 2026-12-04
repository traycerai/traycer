import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useTaskHasNoChats } from "@/hooks/sandboxes/use-rested-task-message-line";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSession,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";

const EPIC_ID = "epic-task-has-no-chats";

describe("useTaskHasNoChats", () => {
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    vi.restoreAllMocks();
  });

  it("reads the session swapped in under it, with no other render", () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    mountEpicSession(outgoing);
    const successor = openLoadedEpicSession(EPIC_ID);
    successor.store
      .getState()
      .applyChatRecords([chatListRow("chat-1", "A chat", 1)], null);
    expect(successor.store.getState().chats.allIds).toEqual(["chat-1"]);
    const { result } = renderHook(() => useTaskHasNoChats(EPIC_ID));
    expect(result.current).toBe(true);

    act(() => {
      replaceMountedEpicSession(outgoing, successor);
    });

    expect(result.current).toBe(false);
  });
});
