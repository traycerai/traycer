import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useContinuedChatFirstId,
  type ListedChats,
} from "@/hooks/chats/use-continued-chat";
import { useAuthStore } from "@/stores/auth/auth-store";

const SECOND = "bcb127befecbadb420f4a35ccf6f9985";

const asked = vi.hoisted(
  (): { chatIds: readonly string[]; enabled: boolean } => ({
    chatIds: [],
    enabled: false,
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
    return {
      data: args.options.enabled
        ? { redirected: [{ chatId: "first", publicationChatId: SECOND }] }
        : undefined,
    };
  },
}));

const CHATS = { chats: { byId: { first: {}, other: {} } } };
const HANDLE: ListedChats = {
  epicId: "task-1",
  store: { getState: () => CHATS, subscribe: () => () => undefined },
};

describe("useContinuedChatFirstId", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-1", username: "Test reader" },
    });
    asked.chatIds = [];
    asked.enabled = false;
  });

  it("names the chat that carried on under an id the task does not list", () => {
    const { result } = renderHook(() =>
      useContinuedChatFirstId(HANDLE, SECOND),
    );

    expect(result.current).toBe("first");
    expect(asked.chatIds).toEqual(["first", "other"]);
  });

  it("asks nothing about a chat the task lists, or about no chat", () => {
    for (const chatId of ["first", null]) {
      const { result } = renderHook(() =>
        useContinuedChatFirstId(HANDLE, chatId),
      );

      expect(result.current).toBeNull();
      expect(asked.enabled).toBe(false);
    }
  });
});
