import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useChatAgentSandboxes } from "@/hooks/sandboxes/use-chat-agent-sandboxes";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";

const boundary = vi.hoisted(() => ({
  binding: { current: null as FakeSandboxBinding | null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => boundary.binding.current,
}));

beforeEach(() => {
  boundary.binding.current = createFakeSandboxBinding();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "me" },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function row(overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    createdByAgentId: "chat-1",
    createdByTaskId: "epic-1",
    ...overrides,
  });
}

/** Every answer is a new object, as each directory tick's is. */
function serve(own: string, other: string): void {
  boundary.binding.current?.auth.listSandboxes.mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      response: {
        sandboxes: [
          row({ id: "mine", displayName: own }),
          row({
            id: "theirs",
            displayName: other,
            createdByAgentId: "chat-2",
          }),
        ],
      },
    }),
  );
}

describe("useChatAgentSandboxes", () => {
  it("re-renders its reader only when this chat's own sandboxes change", async () => {
    const queryClient = new QueryClient();
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    let renders = 0;
    serve("mine", "theirs");
    const { result } = renderHook(
      () => {
        renders += 1;
        return useChatAgentSandboxes("epic-1", "chat-1");
      },
      { wrapper },
    );
    // A reader of the whole list: once it shows a tick's answer, that tick
    // has reached every reader.
    const whole = renderHook(() => useSandboxList().data, { wrapper });
    const tick = async (own: string, other: string): Promise<void> => {
      serve(own, other);
      await act(() => queryClient.refetchQueries());
      await waitFor(() =>
        expect(
          whole.result.current?.sandboxes.map((box) => box.displayName),
        ).toEqual([own, other]),
      );
    };
    await waitFor(() => expect(result.current).toHaveLength(1));
    const settled = renders;

    await tick("mine", "renamed elsewhere");

    expect(renders).toBe(settled);

    await tick("renamed", "renamed elsewhere");

    expect(result.current.map((box) => box.displayName)).toEqual(["renamed"]);
    expect(renders).toBe(settled + 1);
  });
});
