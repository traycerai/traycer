import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useTaskChatPresence } from "@/hooks/chats/use-task-chat-presence";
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
  online: true,
}));
const runtime = vi.hoisted(() => {
  const requester = {
    getRequestContextUserId: () => "user-1",
    onChange: () => () => undefined,
  };
  return {
    hostClient: {
      createRequesterForHostId: vi.fn((hostId: string) =>
        hostId === "test-host" ? requester : null,
      ),
    },
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => (capability.online ? runtime : null),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => capability.archive,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: ({
    client,
    options,
  }: {
    client: unknown;
    options: { enabled: boolean };
  }) => ({
    isEnabled: client !== null && options.enabled,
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
    capability.online = true;
    runtime.hostClient.createRequesterForHostId.mockClear();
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
    expect(runtime.hostClient.createRequesterForHostId).toHaveBeenCalledWith(
      "test-host",
    );

    capability.count = 1;
    rerender();
    expect(result.current).toBe(false);
  });

  it("keeps presence unknown when the capable peer has no requester", () => {
    capability.archive = true;
    capability.count = 0;
    capability.online = false;
    mountConfirmedEmptyTask();
    const { result, rerender } = renderHook(() =>
      useTaskChatPresence(EPIC_ID, true),
    );
    expect(result.current).toBe("unknown");

    capability.online = true;
    rerender();
    expect(result.current).toBe("empty");
  });

  it("keeps an empty legacy task unknown after the list read fails", () => {
    const task = mountConfirmedEmptyTask();
    const { result } = renderHook(() => useTaskChatPresence(EPIC_ID, true));
    expect(result.current).toBe("empty");

    act(() => task.store.getState().setChatRecordListFailed(true));
    expect(result.current).toBe("unknown");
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
