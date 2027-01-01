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
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  useSandboxList,
  useSandboxRows,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { useAuthStore } from "@/stores/auth/auth-store";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import type { AuthService } from "@/lib/auth/auth-service";
import { createAppQueryClient } from "@/lib/query-client";
import { useHostPickerRefresh } from "@/hooks/host/use-host-status-refresh";
import { useRefreshHostDirectoryOnOpen } from "@/hooks/host/use-refresh-host-directory-on-open";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";

const boundary = vi.hoisted(() => ({
  binding: { current: null as FakeSandboxBinding | null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => boundary.binding.current,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
  useRunnerHostOrNull: () => null,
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
  setDesktopWindowOnScreen(true);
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
  it("keeps picker and open reasons scoped after the real dock timer", async () => {
    vi.useFakeTimers();
    try {
      const queryClient = createAppQueryClient();
      const binding = boundary.binding.current;
      if (binding === null) throw new Error("binding not ready");
      const list = { sandboxes: [row({ id: "mine", state: "awake" })] };
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: list,
      });
      const fetchRegisteredHosts = vi
        .fn<AuthService["fetchRegisteredHosts"]>()
        .mockResolvedValue({ hosts: [] });
      Object.assign(binding.auth, {
        fetchRegisteredHosts,
        currentAuthEra: () => ({ identity: "u1", credentialGeneration: 1 }),
      });
      const queryKey = sandboxQueryKeys.list(binding.auth, "u1");
      queryClient.setQueryData(queryKey, list);
      const { result, rerender } = renderHook(
        ({ open }: { readonly open: boolean }) => {
          useSandboxRows();
          useRegisteredHosts();
          useChatAgentSandboxes("epic-1", "chat-1", true, true);
          useRefreshHostDirectoryOnOpen(open);
          return useHostPickerRefresh();
        },
        {
          initialProps: { open: false },
          wrapper: ({ children }: { readonly children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      const picker = result.current;
      if (!picker) throw new Error("picker not ready");
      await act(() => picker.onRefresh());
      rerender({ open: true });
      await act(async () => {
        await queryClient.getQueryCache().find({ queryKey })?.promise;
      });
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(binding.auth.listSandboxes.mock.calls).toEqual([
        ["chat-dock:timer"],
        ["sandbox-query:user-action"],
        ["sandbox-query:mount"],
        ["chat-dock:timer"],
      ]);
      expect(fetchRegisteredHosts.mock.calls.map(([, read]) => read)).toEqual([
        "registry-query:cold-start",
        "registry-query:user-action",
        "registry-query:mount",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a failed cached dock read on session verification with polling off", async ({
    onTestFinished,
  }) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { auth, move } = signalSource("u1");
    onTestFinished(subscribeSignInReadsReask({ auth, queryClient }));
    const binding = boundary.binding.current;
    if (!binding) throw new Error("binding not ready");
    const queryKey = sandboxQueryKeys.list(binding.auth, "u1");
    const list = { sandboxes: [row({ id: "mine", state: "awake" })] };
    queryClient.setQueryData(queryKey, list);
    binding.auth.listSandboxes
      .mockRejectedValueOnce(new Error("temporary list failure"))
      .mockResolvedValue({ kind: "ok", response: list });
    renderHook(() => useChatAgentSandboxes("epic-1", "chat-1", false, false), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    const query = queryClient.getQueryCache().find({ queryKey });
    if (!query) throw new Error("missing sandbox query");
    await act(async () => {
      await expect(query.promise).rejects.toThrow("temporary list failure");
    });
    expect(query.state.status).toBe("error");
    await act(async () => {
      move("verified");
      await query.promise;
    });
    expect(query.state.status).toBe("success");
    expect(binding.auth.listSandboxes.mock.calls).toEqual([
      ["chat-dock:mount"],
      ["account-refresh:retry"],
    ]);
  });

  it.each(
    [0, 1].flatMap((retry) => [
      { retry, polling: true, failed: "timer", recovered: "timer" },
      { retry, polling: false, failed: "mutation", recovered: "mutation" },
      { retry, polling: true, failed: "mutation", recovered: "mutation" },
      { retry, polling: true, failed: "mutation", recovered: "timer" },
    ]),
  )(
    "labels $failed failure → $recovered recovery (polling=$polling, retries=$retry)",
    async ({ retry, polling, failed, recovered }) => {
      vi.useFakeTimers();
      try {
        const queryClient = new QueryClient({
          defaultOptions: {
            queries: { retry, retryDelay: 100, gcTime: 0, staleTime: 60_000 },
          },
        });
        const wrapper = (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        );
        const binding = boundary.binding.current;
        if (binding === null) throw new Error("binding not ready");
        const list = { sandboxes: [row({ id: "mine", state: "awake" })] };
        binding.auth.listSandboxes.mockResolvedValue({
          kind: "ok",
          response: list,
        });
        const queryKey = sandboxQueryKeys.list(binding.auth, "u1");
        queryClient.setQueryData(queryKey, list, {
          updatedAt: Date.now() - 61_000,
        });
        const { result } = renderHook(
          () => {
            useChatAgentSandboxes("epic-1", "chat-1", polling, polling);
            return useSandboxVerb("mine");
          },
          { wrapper },
        );
        const trigger = (reason: string) =>
          act(async () => {
            if (reason === "timer") await vi.advanceTimersByTimeAsync(5_000);
            else await result.current.mutateAsync("stop");
          });
        await act(async () => {
          await queryClient.getQueryCache().find({ queryKey })?.promise;
        });

        for (let attempt = 0; attempt <= retry; attempt++)
          binding.auth.listSandboxes.mockRejectedValueOnce(
            new Error("temporary list failure"),
          );
        await trigger(failed);
        if (retry) await act(() => vi.advanceTimersByTimeAsync(100));
        expect(queryClient.getQueryState(queryKey)?.status).toBe("error");
        await trigger(recovered);
        expect(queryClient.getQueryState(queryKey)?.status).toBe("success");
        expect(binding.auth.listSandboxes.mock.calls).toEqual([
          ["chat-dock:mount"],
          [`chat-dock:${failed}`],
          ...(retry ? [["chat-dock:retry"]] : []),
          [`chat-dock:${recovered}`],
        ]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("stops polling when the desktop window goes off screen", async () => {
    vi.useFakeTimers();
    try {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: 0, staleTime: Infinity },
        },
      });
      const wrapper = (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      );
      const binding = boundary.binding.current;
      if (binding === null) throw new Error("binding not ready");
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [row({ id: "mine", state: "awake" })] },
      });
      queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, "u1"), {
        sandboxes: [row({ id: "mine", state: "awake" })],
      });
      const { result } = renderHook(
        () => useChatAgentSandboxes("epic-1", "chat-1", true, true),
        { wrapper },
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2);
      });
      expect(result.current).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      const readsWhileVisible = binding.auth.listSandboxes.mock.calls.length;
      expect(readsWhileVisible).toBe(1);
      expect(result.current).toHaveLength(1);

      act(() => setDesktopWindowOnScreen(false));
      expect(document.visibilityState).toBe("visible");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(
        readsWhileVisible,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      label: "idle and resting",
      running: false,
      visible: true,
      state: "awake",
      polls: false,
    },
    {
      label: "running",
      running: true,
      visible: true,
      state: "awake",
      polls: true,
    },
    {
      label: "transitioning",
      running: false,
      visible: true,
      state: "stopping",
      polls: true,
    },
    {
      label: "background",
      running: true,
      visible: false,
      state: "awake",
      polls: false,
    },
  ] as const)(
    "polling for $label",
    async ({ running, visible, state: sandboxState, polls }) => {
      vi.useFakeTimers();
      try {
        const queryClient = new QueryClient({
          defaultOptions: {
            queries: { retry: false, gcTime: 0, staleTime: Infinity },
          },
        });
        const wrapper = (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        );
        const binding = boundary.binding.current;
        if (binding === null) throw new Error("binding not ready");
        queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, "u1"), {
          sandboxes: [row({ id: "mine", state: sandboxState })],
        });
        const { result } = renderHook(
          () => useChatAgentSandboxes("epic-1", "chat-1", running, visible),
          { wrapper },
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2);
        });
        expect(result.current).toHaveLength(1);
        const reads = binding.auth.listSandboxes.mock.calls.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(
          reads + (polls ? 1 : 0),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("polls the chat list every five seconds while a sandbox Stop is pending", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0, staleTime: Infinity },
      },
    });
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const binding = boundary.binding.current;
    if (binding === null) throw new Error("binding not ready");
    let finishVerb: (value: {
      kind: "ok";
      settled: false;
      state: null;
    }) => void = () => {
      throw new Error("verb has not started");
    };
    binding.auth.runSandboxVerb.mockReturnValueOnce(
      new Promise((resolve) => {
        finishVerb = resolve;
      }),
    );
    serve("mine", "theirs");
    const { result } = renderHook(
      () => {
        const sandboxes = useChatAgentSandboxes(
          "epic-1",
          "chat-1",
          false,
          true,
        );
        const stop = useSandboxVerb("mine");
        return { sandboxes, stop };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.sandboxes).toHaveLength(1));
    const reads = binding.auth.listSandboxes.mock.calls.length;
    vi.useFakeTimers();
    binding.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [row({ id: "mine", state: "stopping" })] },
    });
    try {
      act(() => {
        void result.current.stop.mutateAsync("stop");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2);
      });
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2);
      });
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads + 1);
      expect(result.current.sandboxes[0]?.state).toBe("stopping");
      finishVerb({ kind: "ok", settled: false, state: null });
    } finally {
      vi.useRealTimers();
    }
  });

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
        return useChatAgentSandboxes("epic-1", "chat-1", false, true);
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
