import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useTaskHasNoChats } from "@/hooks/sandboxes/use-rested-task-message-line";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSession,
  openLoadedEpicSessionOf,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";

const capability = vi.hoisted(() => ({
  archive: false as boolean | null,
  count: undefined as number | undefined,
  incomplete: false,
}));
const viewer = vi.hoisted(() => ({
  getRequestContextUserId: () => "user-1",
  onChange: () => () => undefined,
}));
vi.mock("@/hooks/host/use-named-host-client", () => ({
  useNamedHostClient: (hostId: string | null) =>
    hostId === "test-host" ? viewer : null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => capability.archive,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: ({ options }: { options: { enabled: boolean } }) => ({
    isEnabled: options.enabled,
    fetchStatus: "idle",
    isSuccess: capability.incomplete || capability.count !== undefined,
    data: {
      kind: "counts",
      counts: [
        {
          group: { kind: "bots" },
          ...(capability.incomplete
            ? { kind: "incomplete" }
            : {
                kind: "count",
                count: capability.count,
              }),
        },
      ],
    },
  }),
}));

const EPIC_ID = "epic-task-has-no-chats";

function mountConfirmedEmptyTask() {
  const task = openLoadedEpicSessionOf(EPIC_ID, "test-host", "user-1");
  const {
    statusCycle,
    markChatRecordListAuthoritative,
    noteChatRecordListCycle,
  } = task.store.getState();
  noteChatRecordListCycle(statusCycle);
  markChatRecordListAuthoritative();
  mountEpicSession(task);
  return task;
}

describe("useTaskHasNoChats", () => {
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    vi.restoreAllMocks();
    capability.archive = false;
    capability.count = undefined;
    capability.incomplete = false;
  });

  it("subscribes to the client only while the task needs an archive count", () => {
    const unsubscribe = vi.fn(() => undefined);
    const subscribe = vi.spyOn(viewer, "onChange").mockReturnValue(unsubscribe);
    const task = mountConfirmedEmptyTask();
    capability.archive = null;
    capability.count = 0;
    const { result, rerender } = renderHook(() =>
      useTaskHasNoChats(EPIC_ID, true),
    );
    expect(result.current).toBe(false);
    expect(subscribe).not.toHaveBeenCalled();

    capability.archive = true;
    rerender();
    expect(result.current).toBe(true);
    expect(subscribe).toHaveBeenCalledOnce();

    act(() => {
      task.store
        .getState()
        .applyChatRecords([chatListRow("chat-1", "A chat", 1)], null);
    });
    expect(result.current).toBe(false);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("needs a complete zero archived bot count on a capable peer", () => {
    capability.archive = true;
    mountConfirmedEmptyTask();
    const { result, rerender } = renderHook(() =>
      useTaskHasNoChats(EPIC_ID, true),
    );
    expect(result.current).toBe(false);

    capability.count = 0;
    capability.incomplete = true;
    rerender();
    expect(result.current).toBe(false);

    capability.incomplete = false;
    rerender();
    expect(result.current).toBe(true);

    capability.count = 1;
    rerender();
    expect(result.current).toBe(false);
  });

  it("reads the session swapped in under it, with no other render", () => {
    const outgoing = mountConfirmedEmptyTask();
    const successor = openLoadedEpicSession(EPIC_ID);
    successor.store
      .getState()
      .applyChatRecords([chatListRow("chat-1", "A chat", 1)], null);
    expect(successor.store.getState().chats.allIds).toEqual(["chat-1"]);
    const { result } = renderHook(() => useTaskHasNoChats(EPIC_ID, true));
    expect(result.current).toBe(true);

    act(() => {
      replaceMountedEpicSession(outgoing, successor);
    });

    expect(result.current).toBe(false);
  });
});
