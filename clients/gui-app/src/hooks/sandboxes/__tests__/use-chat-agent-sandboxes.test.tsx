import type {
  SandboxLifecycleVerbFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useChatAgentSandboxes } from "@/hooks/sandboxes/use-chat-agent-sandboxes";
import {
  useSandboxVerb,
  type SandboxVerbOutcome,
} from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { useAuthStore } from "@/stores/auth/auth-store";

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
  it("shows the agent's sandbox suspending until the post-mutation list arrives", async () => {
    notifyManager.setScheduler(queueMicrotask);
    onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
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
    const sent = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(() => {
      sent.resolve();
      return answer.promise;
    });
    // Not visible: no poll stands in for the press.
    const { result } = renderHook(
      () => ({
        rows: useChatAgentSandboxes("epic-1", "chat-1", false, false),
        verb: useSandboxVerb("mine"),
      }),
      { wrapper },
    );
    const listKey = sandboxQueryKeys.list(binding.auth, "u1");
    const listInFlight = () =>
      queryClient.getQueryCache().find({ queryKey: listKey })?.promise;
    await act(async () => {
      await listInFlight();
    });
    expect(result.current.rows[0]?.state).toBe("awake");

    const operation = Promise.withResolvers<SandboxVerbOutcome>();
    await act(async () => {
      void result.current.verb
        .mutateAsync("suspend")
        .then(operation.resolve, operation.reject);
      await sent.promise;
    });
    expect(result.current.rows[0]?.state).toBe("suspending");

    const refreshStarted = Promise.withResolvers<void>();
    const refreshed = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementationOnce(() => {
      refreshStarted.resolve();
      return refreshed.promise;
    });
    await act(async () => {
      answer.resolve({ kind: "ok", settled: true, state: "suspended" });
      await operation.promise;
      await refreshStarted.promise;
    });
    expect(result.current.rows[0]?.state).toBe("suspending");

    await act(async () => {
      refreshed.resolve({
        kind: "ok",
        response: { sandboxes: [row({ id: "mine", state: "suspended" })] },
      });
      await listInFlight();
    });
    expect(result.current.rows[0]?.state).toBe("suspended");
  });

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
