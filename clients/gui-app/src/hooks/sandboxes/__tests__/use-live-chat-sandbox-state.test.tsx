import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { TaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";

const PERSONAL_ENVIRONMENT_ID = vi.hoisted(() => "env-personal");

const sources = vi.hoisted(
  (): {
    binding: FakeSandboxBinding | null;
    serving: ChatServing | null;
    status: StreamConnectionStatus;
    task: TaskSandboxHost;
  } => ({
    binding: null,
    serving: null,
    status: "open",
    task: { kind: "other" },
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));
vi.mock("@/lib/chats/chat-serving-witness", () => ({
  useChatServing: () => sources.serving,
}));
vi.mock("@/hooks/chats/use-chat-stream-sync-state", () => ({
  useChatStreamSyncState: () => ({
    status: sources.status,
    hasContent: true,
    wake: null,
  }),
}));
vi.mock("@/hooks/epic/use-task-sandbox-end", () => ({
  useTaskSandboxHost: () => sources.task,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: [{ kind: "personal" }],
      teamEnvironmentIds: new Set<string>(),
      complete: true,
      personalEnvironmentId: PERSONAL_ENVIRONMENT_ID,
    }),
  }),
);

import {
  useLiveChatSandboxState,
  type HostCopyOnScreen,
} from "@/hooks/sandboxes/use-live-chat-sandbox-state";
import { useSandboxPresences } from "@/hooks/sandboxes/use-sandbox-presence";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";

const HOST = "host-sbx";
const VIEWER = "viewer";
const LIVE: ChatServing = {
  ownerHostId: HOST,
  state: "live",
  catchingUp: null,
};

function listed(
  state: "awake" | "stopped" | "suspending",
): SandboxListResponse {
  return {
    sandboxes: [
      sandboxSummaryFixture({
        hostId: HOST,
        displayName: "test-box",
        environmentId: PERSONAL_ENVIRONMENT_ID,
        state,
      }),
    ],
  };
}

function deferredAnswer() {
  let answer: (result: SandboxListFetchResult) => void = () => {
    throw new Error("the request has not started");
  };
  const promise = new Promise<SandboxListFetchResult>((resolve) => {
    answer = resolve;
  });
  return {
    promise,
    answer: (response: SandboxListResponse) => answer({ kind: "ok", response }),
  };
}

function setup(response: SandboxListResponse, hostCopy: HostCopyOnScreen) {
  const binding = createFakeSandboxBinding();
  sources.binding = binding;
  binding.auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Infinity },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(
    () => {
      const live = useLiveChatSandboxState({
        epicId: "epic",
        chatId: "chat",
        hostId: HOST,
        ownerReachable: true,
        hostCopy,
        arrival: null,
      });
      return {
        ...live,
        view: resolveChatSandbox(live.state, {
          reachable: live.reachable,
          ownedByViewer: true,
          environmentOwned: false,
          startAsked: false,
        }),
        // A second list observer must receive the shared lifecycle answer.
        listedState: useSandboxList().data?.sandboxes[0]?.state,
      };
    },
    { wrapper },
  );
  return { ...rendered, binding, queryClient, wrapper };
}

beforeEach(() => {
  sources.serving = LIVE;
  sources.status = "open";
  sources.task = { kind: "other" };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

afterEach(() => {
  cleanup();
  sources.binding = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

describe("a live chat's sandbox lifecycle reconciliation", () => {
  it.each(["task", "list"])(
    "uses the first post-disconnect list when the %s identifies the sandbox",
    async (source) => {
      sources.status = "reconnecting";
      if (source === "task")
        sources.task = { kind: "sandbox", name: "test-box" };
      const { result, binding } = setup(listed("awake"), "none");
      await waitFor(() =>
        expect(result.current.state.kind).toBe("unreachable"),
      );
      expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    },
  );

  it("reads again when a task later identifies a sandbox missing from the list", async () => {
    sources.status = "reconnecting";
    const { binding, result, rerender, queryClient } = setup(
      { sandboxes: [] },
      "none",
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    binding.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: listed("stopped"),
    });
    sources.task = { kind: "sandbox", name: "test-box" };
    rerender();
    await waitFor(() => expect(result.current.state.kind).toBe("resting"));
  });

  it("does not claim a lifecycle read is pending while unverified, and resumes when eligible", async () => {
    const { result, rerender, binding } = setup(listed("awake"), "none");
    await waitFor(() => expect(result.current.listedState).toBe("awake"));
    act(() => useAuthStore.setState({ status: "unverified" }));
    sources.status = "reconnecting";
    rerender();

    expect(result.current.state.kind).toBe("unreachable");
    expect(result.current.view.line?.text).toBe(
      "test-box is running, but Traycer can’t connect",
    );
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);

    const read = deferredAnswer();
    binding.auth.listSandboxes.mockReturnValueOnce(read.promise);
    act(() => useAuthStore.setState({ status: "signed-in" }));
    rerender();
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    expect(result.current.state.kind).toBe("pending");
    await act(async () => {
      read.answer(listed("awake"));
      await read.promise;
    });
    await waitFor(() => expect(result.current.state.kind).toBe("unreachable"));
  });

  it("finishes the shared lifecycle read when the live tile unmounts during substitution", async () => {
    const live = setup(listed("awake"), "none");
    await waitFor(() => expect(live.result.current.listedState).toBe("awake"));
    const copy = renderHook(() => useSandboxList(), { wrapper: live.wrapper });
    live.binding.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: listed("stopped"),
    });

    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    live.rerender();
    live.unmount();

    await waitFor(() =>
      expect(copy.result.current.data?.sandboxes[0]?.state).toBe("stopped"),
    );
    expect(live.binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });

  it("preserves a task's permanent end when it arrives during an at-rest reconciliation", async () => {
    const { result, rerender, binding } = setup(listed("awake"), "current");
    await waitFor(() => expect(result.current.listedState).toBe("awake"));
    const read = deferredAnswer();
    binding.auth.listSandboxes.mockReturnValueOnce(read.promise);
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    rerender();
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    expect(result.current.state.kind).toBe("connecting");

    const ended = {
      name: "test-box",
      end: {
        state: "destroyed",
        destroyedAt: Date.UTC(2026, 9, 28, 12),
        cause: "verb",
        actor: "you",
        idleMinutes: null,
      },
    } as const;
    sources.task = { kind: "ended", ended };
    rerender();
    expect(result.current.state).toEqual({ kind: "destroyed", ended });
    expect(result.current.view.composer.kind).toBe("line");
    expect(result.current.view.line?.text).toContain("was destroyed");

    await act(async () => {
      read.answer(listed("awake"));
      await read.promise;
    });
    expect(result.current.state).toEqual({ kind: "destroyed", ended });
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });

  it("replaces a stale awake row on a remote Stop without a poll or remount", async () => {
    const { result, rerender, binding } = setup(listed("awake"), "current");
    await waitFor(() => expect(result.current.listedState).toBe("awake"));
    const read = deferredAnswer();
    binding.auth.listSandboxes.mockReturnValueOnce(read.promise);

    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    sources.status = "closed";
    rerender();

    expect(result.current.view).toMatchObject({
      composer: { kind: "waiting" },
      line: { text: "Connecting to test-box…" },
    });
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      read.answer(listed("stopped"));
      await read.promise;
    });
    await waitFor(() =>
      expect(result.current.view).toMatchObject({
        composer: { kind: "wake" },
        line: { place: "footer", text: "test-box is stopped" },
      }),
    );
    expect(result.current.listedState).toBe("stopped");
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not guess a rest or keep reading after a sandbox stream loss", async () => {
    const { result, rerender, binding, queryClient } = setup(
      listed("awake"),
      "none",
    );
    await waitFor(() => expect(result.current.listedState).toBe("awake"));
    sources.status = "reconnecting";
    rerender();

    await waitFor(() => expect(result.current.state.kind).toBe("unreachable"));
    expect(result.current.view.line?.text).toBe(
      "test-box is running, but Traycer can’t connect",
    );
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    rerender();
    sources.status = "closed";
    rerender();
    await act(async () => {
      await queryClient.ensureQueryData({
        queryKey: sandboxQueryKeys.list(binding.auth, VIEWER),
      });
    });
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);

    binding.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: listed("suspending"),
    });
    sources.serving = {
      ownerHostId: HOST,
      state: "catching-up",
      catchingUp: "final-publication",
    };
    rerender();
    await waitFor(() =>
      expect(result.current.view.line?.text).toBe(
        "Suspending test-box · pending",
      ),
    );
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);

    // Pool transcript reconnects are not another owner lifecycle event.
    sources.status = "open";
    rerender();
    sources.status = "reconnecting";
    rerender();
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
  });

  it("does not let an older in-flight awake answer satisfy the handoff read", async () => {
    const { result, rerender, binding, queryClient } = setup(
      listed("awake"),
      "current",
    );
    await waitFor(() => expect(result.current.listedState).toBe("awake"));
    const old = deferredAnswer();
    const current = deferredAnswer();
    binding.auth.listSandboxes
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    const oldRead = queryClient.invalidateQueries({
      queryKey: sandboxQueryKeys.list(binding.auth, VIEWER),
      exact: true,
    });
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );

    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    rerender();
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3),
    );
    await act(async () => {
      old.answer(listed("awake"));
      await oldRead;
    });
    expect(result.current.state.kind).toBe("connecting");
    await act(async () => {
      current.answer(listed("stopped"));
      await current.promise;
    });
    await waitFor(() => expect(result.current.listedState).toBe("stopped"));
  });

  it.each([
    { cards: "one stamped card", ids: ["stamped-single"] },
    { cards: "two stamped cards", ids: ["stamped-first", "stamped-second"] },
  ])(
    "refreshes the list once after attaching $cards to an older empty read",
    async ({ ids }) => {
      const now = vi.spyOn(Date, "now").mockReturnValue(100);
      try {
        const live = setup({ sandboxes: [] }, "none");
        const listKey = sandboxQueryKeys.list(live.binding.auth, VIEWER);
        await waitFor(() =>
          expect(live.queryClient.getQueryData(listKey)).toEqual({
            sandboxes: [],
          }),
        );
        now.mockReturnValue(200);
        const older = deferredAnswer();
        const fresh = deferredAnswer();
        live.binding.auth.listSandboxes
          .mockReturnValueOnce(older.promise)
          .mockReturnValueOnce(fresh.promise);
        void live.queryClient.invalidateQueries({
          queryKey: listKey,
          exact: true,
        });
        await waitFor(() =>
          expect(live.binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
        );

        now.mockReturnValue(300);
        const cards = ids.map((sandboxId) =>
          renderHook(
            () => useSandboxPresences([{ sandboxId, hostId: HOST }])[0],
            {
              wrapper: live.wrapper,
            },
          ),
        );
        expect(cards.map(({ result }) => result.current.kind)).toEqual(
          ids.map(() => "unknown"),
        );
        expect(live.binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
        await act(async () => {
          older.answer({ sandboxes: [] });
          await older.promise;
        });
        await waitFor(() =>
          expect(live.binding.auth.listSandboxes).toHaveBeenCalledTimes(3),
        );

        const sandboxes = ids.map((id) =>
          sandboxSummaryFixture({
            id,
            hostId: HOST,
            environmentId: PERSONAL_ENVIRONMENT_ID,
            state: "awake",
          }),
        );
        await act(async () => {
          fresh.answer({ sandboxes });
          await fresh.promise;
        });
        await waitFor(() =>
          expect(cards.map(({ result }) => result.current)).toEqual(
            sandboxes.map((summary) => ({ kind: "present", summary })),
          ),
        );
        expect(live.binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
      } finally {
        now.mockRestore();
      }
    },
  );

  it("does not reconcile an ordinary host when its stream disconnects", async () => {
    const { result, rerender, binding } = setup({ sandboxes: [] }, "none");
    await waitFor(() => expect(result.current.state.kind).toBe("none"));
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    sources.status = "reconnecting";
    rerender();
    expect(result.current.view.line).toBeNull();
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expect(binding.directory.refresh).not.toHaveBeenCalled();
  });
});
