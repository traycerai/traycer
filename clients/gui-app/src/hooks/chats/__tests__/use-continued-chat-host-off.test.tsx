import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useContinuedChatFirstId,
  type ListedChats,
} from "@/hooks/chats/use-continued-chat";
import { useAuthStore } from "@/stores/auth/auth-store";

// The task's computer has no address: switched off, or its sandbox suspended.
const session = vi.hoisted((): { client: object | null } => ({ client: null }));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => session.client,
}));

const request = vi.fn(() => Promise.reject(new Error("not asked")));
const OFF = {
  getActiveHostId: () => "host-1",
  getActiveHost: () => ({ hostId: "host-1", websocketUrl: null }),
  getRequestContextUserId: () => "u-1",
  getRequestContext: () => ({ userId: "u-1" }),
  onChange: () => () => undefined,
  requestWithSignal: request,
  requestWithOptions: request,
};
const CHATS = { chats: { byId: { first: {}, other: {} } } };
const HANDLE: ListedChats = {
  epicId: "task-1",
  store: { getState: () => CHATS, subscribe: () => () => undefined },
};

describe("a link's chat while the task's computer is off", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-1", username: "Test reader" },
    });
  });

  it.each([
    ["has no address", OFF],
    ["has no client", null],
  ])("is not waited for when the host %s", async (_label, client) => {
    session.client = client;
    const queries = new QueryClient();
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queries}>
        {props.children}
      </QueryClientProvider>
    );

    const { result } = renderHook(
      () =>
        useContinuedChatFirstId(HANDLE, "missing", {
          entry: undefined,
          occasion: null,
          answerSequence: 0,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current).toMatchObject({ firstId: null, waiting: false });
    });
    expect(request).not.toHaveBeenCalled();
  });
});
