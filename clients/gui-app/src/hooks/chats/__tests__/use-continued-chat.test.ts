import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useContinuedChat,
  type ListedChats,
} from "@/hooks/chats/use-continued-chat";
import { useAuthStore } from "@/stores/auth/auth-store";

const SECOND = "bcb127befecbadb420f4a35ccf6f9985";

const asked = vi.hoisted(
  (): {
    chatIds: readonly string[];
    enabled: boolean;
    lookup: "answered" | "out" | "failed";
  } => ({
    chatIds: [],
    enabled: false,
    lookup: "answered",
  }),
);

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: {
    readonly params: { readonly chatIds: readonly string[] };
    readonly options: { readonly enabled: boolean };
  }) => {
    asked.chatIds = args.params.chatIds;
    asked.enabled = args.options.enabled;
    const answered = args.options.enabled && asked.lookup === "answered";
    return {
      data: answered
        ? { redirected: [{ chatId: "first", publicationChatId: SECOND }] }
        : undefined,
      // As TanStack has it: a query that is off is pending too.
      isPending: !answered && asked.lookup !== "failed",
      isEnabled: args.options.enabled,
    };
  },
}));

const CHATS = { chats: { byId: { first: {}, other: {} } } };
const HANDLE: ListedChats = {
  epicId: "task-1",
  hostId: "host-1",
  store: { getState: () => CHATS, subscribe: () => () => undefined },
};

describe("useContinuedChat", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-1", username: "Test reader" },
    });
    asked.chatIds = [];
    asked.enabled = false;
    asked.lookup = "answered";
  });

  it("names the viewer's chat on the task's computer that carried on under an id the task does not list", () => {
    const { result } = renderHook(() => useContinuedChat(HANDLE, SECOND));

    expect(result.current).toEqual({
      chat: {
        ownerUserId: "u-1",
        hostId: "host-1",
        chatId: "first",
        publicationChatId: SECOND,
      },
      waiting: false,
    });
    expect(asked.chatIds).toEqual(["first", "other"]);
  });

  it.each([
    ["out", true],
    ["failed", false],
  ] as const)("while the lookup is %s, waiting is %s", (lookup, waiting) => {
    asked.lookup = lookup;

    const { result } = renderHook(() => useContinuedChat(HANDLE, SECOND));

    expect(result.current).toEqual({ chat: null, waiting });
  });

  it("asks nothing about a chat the task lists, or about no chat", () => {
    for (const chatId of ["first", null]) {
      const { result } = renderHook(() => useContinuedChat(HANDLE, chatId));

      expect(result.current).toEqual({ chat: null, waiting: false });
      expect(asked.enabled).toBe(false);
    }
  });
});
