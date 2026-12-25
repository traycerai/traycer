import { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useEpicDeleteAgentSubtree,
  type SubtreeDeleteResult,
} from "@/hooks/epic/use-epic-delete-agent-subtree";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

const deletionRuntime = vi.hoisted(() => {
  const calls: Array<{
    kind: "chat";
    id: string;
    hostId: string;
  }> = [];
  const preparedIds: string[] = [];
  const rolledBackIds: string[] = [];
  let releaseFirst: (() => void) | null = null;
  let shouldHoldFirstChat = false;
  let holdChatId: string | null = null;
  let releaseHeldChat: (() => void) | null = null;
  let failureChatId: string | null = null;
  let refusedChatId: string | null = null;
  let requestedChatId: string | null = null;
  let blockedReason: string | null = null;
  let blockedReasonAfterFirstDelete: string | null = null;

  const node = (id: string, parentId: string | null) => ({
    id,
    parentId,
    title: id,
    type: "chat",
    status: null,
    createdAt: 0,
    updatedAt: 0,
  });

  const makeState = () => ({
    chatRecordListAuthoritative: true,
    chatListCoverage: "whole" as "whole" | "unarchived",
    tree: {
      rootIds: ["root"],
      childrenByParent: {
        root: ["chat-child"],
        "chat-child": ["chat-grandchild"],
      },
      nodeById: {
        root: node("root", null),
        "chat-child": node("chat-child", "root"),
        "chat-grandchild": node("chat-grandchild", "chat-child"),
      },
    },
    chats: {
      byId: {
        root: { hostId: "host-root", docResident: false },
        "chat-child": { hostId: "host-child", docResident: false },
        "chat-grandchild": { hostId: "host-grandchild", docResident: false },
      },
    },
  });
  let state = makeState();

  return {
    calls,
    preparedIds,
    rolledBackIds,
    get state() {
      return state;
    },
    resetState() {
      state = makeState();
    },
    setHoldFirstChat(value: boolean) {
      shouldHoldFirstChat = value;
    },
    setHoldChatId(id: string | null) {
      holdChatId = id;
      releaseHeldChat = null;
    },
    releaseHeldChat() {
      releaseHeldChat?.();
    },
    setFailureChatId(id: string | null) {
      failureChatId = id;
    },
    setRefusedChatId(id: string | null) {
      refusedChatId = id;
    },
    setRequestedChatId(id: string | null) {
      requestedChatId = id;
    },
    setBlockedReason(reason: string | null) {
      blockedReason = reason;
    },
    setBlockedReasonAfterFirstDelete(reason: string | null) {
      blockedReasonAfterFirstDelete = reason;
    },
    releaseFirst() {
      releaseFirst?.();
    },
    blockedReasonForState(
      _current: typeof state,
      nestedAgentsKnown: boolean,
    ): string | null {
      if (!nestedAgentsKnown) {
        return "Nested agents are still loading.";
      }
      return calls.length > 0 && blockedReasonAfterFirstDelete !== null
        ? blockedReasonAfterFirstDelete
        : blockedReason;
    },
    prepare(id: string): () => void {
      preparedIds.push(id);
      return () => rolledBackIds.push(id);
    },
    deleteChat: async (input: { chatId: string; hostId: string }) => {
      calls.push({ kind: "chat", id: input.chatId, hostId: input.hostId });
      if (calls.length === 1 && shouldHoldFirstChat) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      if (input.chatId === holdChatId) {
        await new Promise<void>((resolve) => {
          releaseHeldChat = resolve;
        });
      }
      if (input.chatId === failureChatId) throw new Error("delete rejected");
      if (input.chatId === requestedChatId) {
        return { deleted: false, outcome: "requested" as const };
      }
      if (input.chatId === refusedChatId) {
        return { deleted: false, outcome: "applied" as const };
      }
      return { deleted: true, outcome: "applied" as const };
    },
  };
});

vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({
    epicId: "epic-cascade-test",
    store: { getState: () => deletionRuntime.state },
  }),
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "session-host",
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicDeleteChatInBatch: () => ({ mutateAsync: deletionRuntime.deleteChat }),
}));

vi.mock("@/lib/epics/agent-subtree-delete", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/epics/agent-subtree-delete")>();
  const { selectNestedAgentsKnown } = await import("@/lib/epic-tree-cascade");
  return {
    ...actual,
    agentSubtreeDeleteBlockedReason: (state: typeof deletionRuntime.state) =>
      deletionRuntime.blockedReasonForState(
        state,
        selectNestedAgentsKnown(state),
      ),
  };
});

vi.mock("@/lib/epics/prepare-agent-delete", () => ({
  prepareAgentDelete: (id: string) => deletionRuntime.prepare(id),
}));

const queryClient = new QueryClient({
  defaultOptions: { mutations: { retry: false } },
});

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

const CONFIRMED_IDS = ["chat-grandchild", "chat-child", "root"] as const;

describe("useEpicDeleteAgentSubtree", () => {
  afterEach(() => {
    cleanup();
    bound.binding = null;
    useAuthStore.getState().setSignedOut();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    queryClient.clear();
    deletionRuntime.calls.length = 0;
    deletionRuntime.preparedIds.length = 0;
    deletionRuntime.rolledBackIds.length = 0;
    deletionRuntime.setHoldFirstChat(false);
    deletionRuntime.setHoldChatId(null);
    deletionRuntime.setFailureChatId(null);
    deletionRuntime.setRefusedChatId(null);
    deletionRuntime.setRequestedChatId(null);
    deletionRuntime.setBlockedReason(null);
    deletionRuntime.setBlockedReasonAfterFirstDelete(null);
    deletionRuntime.resetState();
  });

  it("deletes the confirmed all-depth mixed-host snapshot leaf-first", async () => {
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = false;
    await act(async () => {
      deleted = (
        await result.current.deleteSubtree("root", CONFIRMED_IDS, null)
      ).complete;
    });

    expect(deleted).toBe(true);
    expect(deletionRuntime.calls).toEqual([
      { kind: "chat", id: "chat-grandchild", hostId: "host-grandchild" },
      { kind: "chat", id: "chat-child", hostId: "host-child" },
      { kind: "chat", id: "root", hostId: "host-root" },
    ]);
    expect(deletionRuntime.preparedIds).toEqual([...CONFIRMED_IDS]);
  });

  it("keeps membership and host snapshots while earlier deletes are pending", async () => {
    deletionRuntime.setHoldFirstChat(true);
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });
    let deletion: Promise<SubtreeDeleteResult> | null = null;

    act(() => {
      deletion = result.current.deleteSubtree("root", CONFIRMED_IDS, null);
    });
    await waitFor(() => expect(deletionRuntime.calls).toHaveLength(1));
    deletionRuntime.state.tree.childrenByParent.root = [];
    deletionRuntime.state.tree.childrenByParent["chat-child"] = [];
    deletionRuntime.state.chats.byId["chat-child"].hostId =
      "host-child-after-snapshot";

    await act(async () => {
      deletionRuntime.releaseFirst();
      await deletion;
    });

    expect(deletionRuntime.calls.map(({ id }) => id)).toEqual([
      "chat-grandchild",
      "chat-child",
      "root",
    ]);
    expect(deletionRuntime.calls[0]?.hostId).toBe("host-grandchild");
    expect(deletionRuntime.calls[1]?.hostId).toBe("host-child");
  });

  it("stops before a parent that gets a chat it is not deleting while an earlier delete is pending", async () => {
    deletionRuntime.setHoldFirstChat(true);
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });
    let deletion: Promise<SubtreeDeleteResult> | null = null;

    act(() => {
      deletion = result.current.deleteSubtree("root", CONFIRMED_IDS, null);
    });
    await waitFor(() => expect(deletionRuntime.calls).toHaveLength(1));
    // A chat moves under the chat still to be deleted, outside the confirmed set.
    deletionRuntime.state.tree.childrenByParent["chat-child"] = [
      "chat-grandchild",
      "chat-moved",
    ];
    Object.assign(deletionRuntime.state.tree.nodeById, {
      "chat-moved": {
        id: "chat-moved",
        parentId: "chat-child",
        title: "chat-moved",
        type: "chat",
        status: null,
        createdAt: 0,
        updatedAt: 0,
      },
    });

    let deleted = true;
    await act(async () => {
      deletionRuntime.releaseFirst();
      deleted = (await deletion)?.complete ?? true;
    });

    expect(deleted).toBe(false);
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toBe(
        "Deleted 1 of 3 agents; stopped at “chat-child”: “chat-child” has a chat under it that isn't being deleted.",
      ),
    );
    expect(deletionRuntime.calls.map(({ id }) => id)).toEqual([
      "chat-grandchild",
    ]);
  });

  it("sends no later delete once the sign-in ended while an earlier one was held, and the error stays unshown", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      deletionRuntime.setHoldFirstChat(true);
      const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
        wrapper,
      });
      act(() => {
        void result.current.deleteSubtree("root", CONFIRMED_IDS, null);
      });
      await waitFor(() => expect(deletionRuntime.calls).toHaveLength(1));

      await signIn.switchTo("user-b");
      act(() => {
        deletionRuntime.releaseFirst();
      });
      await waitFor(() => expect(result.current.mutation.isError).toBe(true));

      expect(deletionRuntime.calls.map(({ id }) => id)).toEqual([
        "chat-grandchild",
      ]);
      expect(
        reportedSaveFailure(
          result.current.mutation.error,
          "Couldn't confirm deletion.",
        ),
      ).toBeNull();
    } finally {
      signIn.dispose();
    }
  });

  it("shows confirmed progress when the same account signs back in during a delete", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      deletionRuntime.setHoldFirstChat(true);
      const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
        wrapper,
      });
      act(() => {
        void result.current.deleteSubtree("root", CONFIRMED_IDS, null);
      });
      await waitFor(() => expect(deletionRuntime.calls).toHaveLength(1));
      await signIn.reenter();
      act(() => deletionRuntime.releaseFirst());
      await waitFor(() => expect(result.current.mutation.isError).toBe(true));
      const error = result.current.mutation.error;
      expect(error?.message).toBe(
        "Deleted 1 of 3 agents; stopped at “chat-child”: Couldn't confirm deletion.",
      );
      expect(reportedSaveFailure(error, error?.message ?? "")?.message).toBe(
        error?.message,
      );
    } finally {
      signIn.dispose();
    }
  });

  it("keeps progress when an in-flight delete fails after the same account signs back in", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      deletionRuntime.setHoldFirstChat(true);
      deletionRuntime.setFailureChatId("chat-grandchild");
      const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
        wrapper,
      });
      act(() => {
        void result.current.deleteSubtree("root", CONFIRMED_IDS, null);
      });
      await waitFor(() => expect(deletionRuntime.calls).toHaveLength(1));
      await signIn.reenter();
      act(() => deletionRuntime.releaseFirst());
      await waitFor(() => expect(result.current.mutation.isError).toBe(true));
      expect(result.current.mutation.error?.message).toBe(
        "Deleted 0 of 3 agents; stopped at “chat-grandchild”: Couldn't confirm deletion.",
      );
    } finally {
      signIn.dispose();
    }
  });

  it("stops where the caller's recheck gives a reason, and hands it the ids not deleted yet", async () => {
    const remainingSeen: Array<readonly string[]> = [];
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = true;
    await act(async () => {
      deleted = (
        await result.current.deleteSubtree(
          "root",
          CONFIRMED_IDS,
          (_state, remaining) => {
            remainingSeen.push(remaining);
            return remaining.length === 2 ? "the bot changed" : null;
          },
        )
      ).complete;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toBe(
        "Deleted 1 of 3 agents; stopped at “chat-child”: the bot changed",
      ),
    );

    expect(deleted).toBe(false);
    expect(remainingSeen).toEqual([
      ["chat-grandchild", "chat-child", "root"],
      ["chat-child", "root"],
    ]);
    expect(deletionRuntime.calls).toEqual([
      { kind: "chat", id: "chat-grandchild", hostId: "host-grandchild" },
    ]);
  });

  it("stops on the first rejected delete and rolls back that member", async () => {
    deletionRuntime.setFailureChatId("chat-child");
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = true;
    await act(async () => {
      deleted = (
        await result.current.deleteSubtree("root", CONFIRMED_IDS, null)
      ).complete;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain(
        "Deleted 1 of 3 agents",
      ),
    );

    expect(deleted).toBe(false);
    expect(deletionRuntime.calls).toEqual([
      { kind: "chat", id: "chat-grandchild", hostId: "host-grandchild" },
      { kind: "chat", id: "chat-child", hostId: "host-child" },
    ]);
    expect(deletionRuntime.rolledBackIds).toEqual(["chat-child"]);
    expect(result.current.mutation.isPending).toBe(false);
  });

  it("stops when a chat delete reports false after an earlier delete succeeds", async () => {
    deletionRuntime.setRefusedChatId("chat-child");
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = true;
    await act(async () => {
      deleted = (
        await result.current.deleteSubtree("root", CONFIRMED_IDS, null)
      ).complete;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain(
        "Deleted 1 of 3 agents",
      ),
    );

    expect(deleted).toBe(false);
    expect(deletionRuntime.calls.map(({ id }) => id)).toEqual([
      "chat-grandchild",
      "chat-child",
    ]);
    expect(deletionRuntime.rolledBackIds).toEqual(["chat-child"]);
  });

  it("refuses a confirmation snapshot that no longer matches the tree", async () => {
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = true;
    await act(async () => {
      deleted = (await result.current.deleteSubtree("root", ["root"], null))
        .complete;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain(
        "nested agents changed",
      ),
    );

    expect(deleted).toBe(false);
    expect(deletionRuntime.calls).toEqual([]);
  });

  it("refuses a blocker before dispatch and reports the blocking reason", async () => {
    deletionRuntime.setBlockedReason("“chat-child” is working.");
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = true;
    await act(async () => {
      deleted = (
        await result.current.deleteSubtree("root", CONFIRMED_IDS, null)
      ).complete;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain("chat-child"),
    );

    expect(deleted).toBe(false);
    expect(deletionRuntime.calls).toEqual([]);
  });

  it("rechecks blockers before each delete and leaves remaining parents untouched", async () => {
    deletionRuntime.setBlockedReasonAfterFirstDelete(
      "“chat-child” is working.",
    );
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = true;
    await act(async () => {
      deleted = (
        await result.current.deleteSubtree("root", CONFIRMED_IDS, null)
      ).complete;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain(
        "Deleted 1 of 3 agents",
      ),
    );

    expect(deleted).toBe(false);
    expect(deletionRuntime.calls.map(({ id }) => id)).toEqual([
      "chat-grandchild",
    ]);
  });

  it.each([
    ["preflight", "“chat-child” is working."],
    [
      "requested",
      "Deletion was requested on its host and is not confirmed yet.",
    ],
    ["refused", "Deletion was refused."],
  ])("keeps progress for a %s after the sign-in ends", async (kind, reason) => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      if (kind === "preflight") deletionRuntime.setHoldFirstChat(true);
      else {
        deletionRuntime.setHoldChatId("chat-child");
        if (kind === "requested")
          deletionRuntime.setRequestedChatId("chat-child");
        else deletionRuntime.setRefusedChatId("chat-child");
      }
      const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
        wrapper,
      });
      act(() => {
        void result.current.deleteSubtree("root", CONFIRMED_IDS, null);
      });
      await waitFor(() =>
        expect(deletionRuntime.calls).toHaveLength(
          kind === "preflight" ? 1 : 2,
        ),
      );
      await signIn.reenter();
      act(() => {
        if (kind === "preflight") {
          deletionRuntime.setBlockedReasonAfterFirstDelete(reason);
          deletionRuntime.releaseFirst();
        } else deletionRuntime.releaseHeldChat();
      });
      await waitFor(() => expect(result.current.mutation.isError).toBe(true));
      const error = result.current.mutation.error;
      const message = `Deleted 1 of 3 agents; stopped at “chat-child”: ${reason}`;
      expect(error?.message).toBe(message);
      expect(reportedSaveFailure(error, message)?.message).toBe(message);
      expect(deletionRuntime.calls.map(({ id }) => id)).toEqual(
        kind === "preflight"
          ? ["chat-grandchild"]
          : ["chat-grandchild", "chat-child"],
      );
    } finally {
      signIn.dispose();
    }
  });

  it("stops after the first delete when the task's list turns partial while it is held", async () => {
    deletionRuntime.setHoldFirstChat(true);
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });
    let deletion: Promise<SubtreeDeleteResult> | null = null;

    act(() => {
      deletion = result.current.deleteSubtree("root", CONFIRMED_IDS, null);
    });
    await waitFor(() => expect(deletionRuntime.calls).toHaveLength(1));
    deletionRuntime.state.chatListCoverage = "unarchived";

    await act(async () => {
      deletionRuntime.releaseFirst();
      await deletion;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toBe(
        "Deleted 1 of 3 agents; stopped at “chat-child”: Nested agents are still loading.",
      ),
    );

    expect(deletionRuntime.calls.map(({ id }) => id)).toEqual([
      "chat-grandchild",
    ]);
  });

  it("refuses an incomplete chat-record snapshot before attempting any row", async () => {
    deletionRuntime.state.chatRecordListAuthoritative = false;
    const { result } = renderHook(() => useEpicDeleteAgentSubtree(), {
      wrapper,
    });

    let deleted = true;
    await act(async () => {
      deleted = (
        await result.current.deleteSubtree("root", CONFIRMED_IDS, null)
      ).complete;
    });
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain(
        "Nested agents are still loading",
      ),
    );

    expect(deleted).toBe(false);
    expect(deletionRuntime.calls).toEqual([]);
  });
});
