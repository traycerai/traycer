import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { Profiler, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi, onTestFinished } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import {
  sandboxListQueryOptions,
  sandboxListReadSequence,
  useSandboxList,
} from "../use-sandbox-list-query";

const HOST = "sandbox-host";
const VIEWER = "viewer";
const sources = vi.hoisted<{
  binding: FakeSandboxBinding | null;
  serving: ChatServing | null;
}>(() => ({ binding: null, serving: null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));
vi.mock("@/lib/chats/chat-serving-witness", () => ({
  useChatServing: () => sources.serving,
}));
vi.mock("@/hooks/chats/use-chat-stream-sync-state", () => ({
  useChatStreamSyncState: () => ({ status: "open", hasContent: true }),
}));
vi.mock("@/hooks/epic/use-task-sandbox-end", () => ({
  useTaskSandboxHost: () => ({ kind: "other" }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => HOST,
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [],
    isError: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));
const PERSONAL_ENVIRONMENT_ID = vi.hoisted(() => "env-personal");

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

import { useLiveChatSandboxState } from "@/hooks/sandboxes/use-live-chat-sandbox-state";
import {
  useHostOptions,
  type HostOptions,
} from "@/components/settings/host-scope/use-host-options";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import {
  NO_HOST_OPTION_REFUSALS,
  pickableHostOptions,
} from "@/components/settings/host-scope/host-option-model";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { SandboxReadyLineForChat } from "@/components/sandboxes/pending-sandbox-sends";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useSandboxPresences } from "@/hooks/sandboxes/use-sandbox-presence";
import { useChatAgentSandboxes } from "@/hooks/sandboxes/use-chat-agent-sandboxes";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";

function registry(state: "awake" | "stopped"): HostListResponse {
  return {
    hosts: [
      {
        hostId: HOST,
        displayName: "test-box",
        kind: "sandbox",
        platform: "linux",
        publicKey: "test-key",
        createdAt: "2026-10-28T00:00:00Z",
        updatePolicy: "manual",
        sandboxState: state,
        sandboxFrozen: false,
        status: {
          connectivity: "connectable",
          viewerReachability: "unknown",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "1.0.0",
          lastSeenAt: "2026-10-28T00:00:00Z",
        },
      },
    ],
  };
}

function listed(state: "awake" | "stopped"): SandboxListFetchResult {
  return {
    kind: "ok",
    response: {
      sandboxes: [
        sandboxSummaryFixture({
          hostId: HOST,
          displayName: "test-box",
          environmentId: PERSONAL_ENVIRONMENT_ID,
          state,
        }),
      ],
    },
  };
}

/** Real registry/list queries, host options, picker chip, and chat footer. */
function ChatHostStatus(): ReactNode {
  const live = useLiveChatSandboxState({
    epicId: "epic",
    chatId: "chat",
    hostId: HOST,
    ownerReachable: true,
    hostCopy: "none",
    arrival: null,
  });
  const view = resolveChatSandbox(live.state, {
    reachable: live.reachable,
    ownedByViewer: true,
    environmentOwned: false,
    startAsked: false,
  });
  const options = useHostOptions();
  return (
    <>
      <HostSwitcher
        hosts={options.hosts}
        selected={options.hosts.find((host) => host.hostId === HOST) ?? null}
        onSelect={() => undefined}
        action={null}
        surface="inline"
        intent="pin"
        consequence={null}
        refusalByHostId={NO_HOST_OPTION_REFUSALS}
        inertExceptHostId={null}
        disabled={false}
        isLoading={options.isLoading}
        listsFailed={options.listsFailed}
        accountHasHost={false}
        onRetryLists={options.retryLists}
        updateViewForHost={null}
        composer={null}
        environmentLabelForHost={null}
      />
      <ChatSandboxFooter line={view.line} typingStarts changeHost={null} />
    </>
  );
}

function setup() {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
  sources.serving = { ownerHostId: HOST, state: "live", catchingUp: null };
  const fake = createFakeSandboxBinding();
  const fetchRegisteredHosts =
    vi.fn<(era: AuthEra) => Promise<HostListResponse | null>>();
  const binding = {
    ...fake,
    auth: {
      ...fake.auth,
      currentAuthEra: (): AuthEra => ({
        identity: VIEWER,
        credentialGeneration: 1,
      }),
      fetchRegisteredHosts,
    },
    directory: {
      ...fake.directory,
      getLocalEntry: () => null,
      snapshot: () => [],
    },
  };
  sources.binding = binding;
  binding.auth.listSandboxes.mockResolvedValue(listed("awake"));
  const runner = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://auth.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
    hostManagement: null,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, retry: false, gcTime: 0 },
    },
  });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runner}>
        <ChatHostStatus />
      </RunnerHostContext>
    </QueryClientProvider>
  );
  return { binding, fetchRegisteredHosts, queryClient, runner, tree };
}

afterEach(() => {
  cleanup();
  sources.binding = null;
  sources.serving = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
  usePendingSandboxSendStore.setState(
    usePendingSandboxSendStore.getInitialState(),
    true,
  );
});

it("withholds a sandbox on the first read, offers retry after failure and accepts an empty answer", async () => {
  const { binding, fetchRegisteredHosts, queryClient, runner } = setup();
  fetchRegisteredHosts.mockResolvedValue(registry("awake"));
  const first = Promise.withResolvers<SandboxListFetchResult>();
  const retry = Promise.withResolvers<SandboxListFetchResult>();
  binding.auth.listSandboxes
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(retry.promise);
  const { result } = renderHook(useHostOptions, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostContext value={runner}>{children}</RunnerHostContext>
      </QueryClientProvider>
    ),
  });
  await waitFor(() =>
    expect(result.current.hosts.some((h) => h.hostId === HOST)).toBe(true),
  );
  const choices = () =>
    pickableHostOptions(result.current.hosts, null).map((h) => h.hostId);
  expect(result.current.isLoading).toBe(true);
  expect(choices()).not.toContain(HOST);
  first.resolve({ kind: "network-error", detail: "offline" });
  await waitFor(() => expect(result.current.listsFailed).toBe(true));
  expect(result.current.isLoading).toBe(false);
  expect(choices()).not.toContain(HOST);
  act(() => result.current.retryLists());
  await waitFor(() => expect(result.current.isLoading).toBe(true));
  retry.resolve({ kind: "ok", response: { sandboxes: [] } });
  await waitFor(() => expect(result.current.listsResolved).toBe(true));
  expect(result.current.listsFailed).toBe(false);
  expect(choices()).not.toContain(HOST);
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
});

it("asks what ended a new sandbox only after a fresh list repeats an older omission", async ({
  onTestFinished,
}) => {
  const { binding, queryClient } = setup();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const next = Promise.withResolvers<SandboxListFetchResult>();
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [] } })
    .mockReturnValueOnce(next.promise);
  await queryClient.fetchQuery(
    sandboxListQueryOptions(binding.auth, VIEWER, true),
  );
  clock.mockReturnValue(now + 100);
  renderHook(
    () => useSandboxPresences([{ sandboxId: "just-created", hostId: HOST }])[0],
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  await waitFor(() =>
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
  );
  expect(binding.auth.listSandboxes.mock.calls[1]).toEqual([
    "sandbox-query:mismatch",
  ]);
  expect(binding.auth.getSandbox).not.toHaveBeenCalled();
  next.resolve({ kind: "ok", response: { sandboxes: [] } });
  await waitFor(() =>
    expect(binding.auth.getSandbox).toHaveBeenCalledWith("just-created"),
  );
});

it("asks for the list again for a sandbox that joins one whose read failed", async () => {
  const { binding, queryClient } = setup();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  onTestFinished(() => {
    clock.mockRestore();
  });
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [] } })
    .mockResolvedValue({ kind: "network-error", detail: "offline" });
  await queryClient.fetchQuery(
    sandboxListQueryOptions(binding.auth, VIEWER, true),
  );
  clock.mockReturnValue(now + 100);
  const first = [{ sandboxId: "joins-1", hostId: HOST }];
  const { rerender } = renderHook(
    ({ sandboxes }) => useSandboxPresences(sandboxes),
    {
      initialProps: { sandboxes: first },
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  const asked = binding.auth.listSandboxes.mock.calls.length;

  // Seen at the same moment as the first, so only its id tells them apart.
  rerender({ sandboxes: [...first, { sandboxId: "joins-2", hostId: HOST }] });

  await waitFor(() =>
    expect(binding.auth.listSandboxes.mock.calls.length).toBeGreaterThan(asked),
  );
});

it.each(["forward", "reverse"])(
  "isolates live hosts, picker and raw reads in %s observer order",
  async (order) => {
    const { binding, fetchRegisteredHosts, queryClient, runner } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    const first = sandboxSummaryFixture({
      id: "sandbox-a",
      hostId: HOST,
      displayName: "test-box",
      environmentId: PERSONAL_ENVIRONMENT_ID,
      idleMinutes: 30,
    });
    const other = sandboxSummaryFixture({
      id: "sandbox-b",
      hostId: "other-host",
      displayName: "other-box",
      environmentId: PERSONAL_ENVIRONMENT_ID,
      createdByAgentId: "chat-1",
      createdByTaskId: "epic",
    });
    const initial = {
      sandboxes: [first, other],
    };
    usePendingSandboxSendStore.getState().add(
      pendingSend({
        id: "delivered-chat-send",
        userId: null,
        delivery: {
          chatId: "chat-1",
          hostId: HOST,
          sandboxId: first.id,
          readySeconds: 24,
        },
      }),
    );
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: initial,
    });

    const renders = vi.fn<(id: string) => void>();
    const commits = vi.fn<(id: string) => void>();
    const picker = vi.fn<(options: HostOptions) => void>();
    function Live({ id, hostId }: { id: string; hostId: string }) {
      const live = useLiveChatSandboxState({
        epicId: "epic",
        chatId: "chat",
        hostId: hostId,
        ownerReachable: true,
        hostCopy: "none",
        arrival: null,
      });
      renders(id);
      const view = resolveChatSandbox(live.state, {
        reachable: live.reachable,
        ownedByViewer: true,
        environmentOwned: false,
        startAsked: false,
      });
      return (
        <>
          <output data-testid={id}>{live.state.kind}</output>
          <ChatSandboxFooter line={view.line} typingStarts changeHost={null} />
        </>
      );
    }
    function Picker() {
      const options = useHostOptions();
      renders("picker");
      picker(options);
      const summary = options.hosts.find((h) => h.hostId === HOST)?.sandbox
        ?.summary;
      return <output data-testid="picker">{String(summary?.frozen)}</output>;
    }
    function Agent() {
      const rows = useChatAgentSandboxes("epic", "chat-1", false, true);
      renders("agent");
      return (
        <output data-testid="agent">
          {rows.map((row) => row.state).join(",")}
        </output>
      );
    }
    function Presence() {
      const [presence] = useSandboxPresences([
        { sandboxId: first.id, hostId: HOST },
      ]);
      renders("presence");
      return <output data-testid="presence">{presence.kind}</output>;
    }
    function Raw() {
      const { data } = useSandboxList();
      renders("raw");
      return (
        <output data-testid="raw">
          {data ? sandboxListReadSequence(data) : null}
        </output>
      );
    }
    const workspace = (
      <HostWorkspaceSelector
        disabled={false}
        surface={{
          kind: "chat",
          hostId: HOST,
          epicId: "epic",
          tabId: "tab",
          ownerId: "chat-1",
          binding: { entries: [] } satisfies WorktreeBinding,
          isOwnerActive: false,
          hasActiveTurn: false,
          ownerLabel: "Chat",
          inFlightWorktreeIntent: null,
          failedWorktreePaths: [],
          queueEdit: null,
          missingWorktreePaths: [],
          bindingResolved: true,
          onBindingCommitted: null,
          onMoveToHost: () => undefined,
          readOnly: false,
          folderless: false,
        }}
      />
    );
    function tree(secondHost: string) {
      const readers = Object.entries({
        a: <Live id="a" hostId={HOST} />,
        b: <Live id="b" hostId={secondHost} />,
        picker: <Picker />,
        workspace,
        ready: <SandboxReadyLineForChat chatId="chat-1" />,
        presence: <Presence />,
        agent: <Agent />,
        raw: <Raw />,
      });
      if (order === "reverse") readers.reverse();
      return (
        <QueryClientProvider client={queryClient}>
          <HostRuntimeTestProvider>
            <RunnerHostContext value={runner}>
              {readers.map(([id, node]) => (
                <Profiler key={id} id={id} onRender={(name) => commits(name)}>
                  {node}
                </Profiler>
              ))}
            </RunnerHostContext>
          </HostRuntimeTestProvider>
        </QueryClientProvider>
      );
    }
    const view = render(tree(other.hostId));
    const output = (id: string) => screen.getByTestId(id).textContent;
    const delivered = () =>
      new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await waitFor(() => {
      expect(output("picker")).toBe("false");
      expect(output("sandbox-ready-line-toggle")).toContain("test-box");
      expect(output("presence")).toBe("present");
      expect(output("agent")).toBe("awake");
      expect(Number(output("raw"))).toBeGreaterThan(0);
    });
    await act(delivered);
    const readHosts = picker.mock.lastCall?.[0].readHosts;
    if (!readHosts) throw new Error("expected settled picker");
    const frozenAtDispatch = () =>
      readHosts().find((h) => h.hostId === HOST)?.sandbox?.summary?.frozen;
    expect(frozenAtDispatch()).toBe(false);
    const requests = binding.auth.listSandboxes.mock.calls.length;
    const counts = () => ({
      renders: renders.mock.calls.map(([id]) => id).sort(),
      commits: commits.mock.calls.map(([id]) => id).sort(),
    });
    async function reply(rows: SandboxListResponse["sandboxes"]) {
      commits.mockClear();
      renders.mockClear();
      const previous = Number(output("raw"));
      const held = Promise.withResolvers<SandboxListFetchResult>();
      binding.auth.listSandboxes.mockReturnValueOnce(held.promise);
      let read: Promise<void> | undefined;
      await act(async () => {
        read = queryClient.refetchQueries({
          queryKey: sandboxQueryKeys.list(binding.auth, VIEWER),
          exact: true,
        });
        await delivered();
      });
      expect(counts()).toEqual({ renders: [], commits: [] });
      await act(async () => {
        held.resolve({
          kind: "ok",
          response: { sandboxes: structuredClone(rows) },
        });
        await read;
        await delivered();
      });
      expect(Number(output("raw"))).toBeGreaterThan(previous);
      const result = counts();
      await act(delivered);
      expect(counts()).toEqual(result);
      return result;
    }

    expect(await reply(initial.sandboxes)).toEqual({
      renders: ["presence", "raw"],
      commits: ["presence", "raw"],
    });
    // No transition stamp change. A press must see the same freeze as the chip.
    const frozen = { ...first, frozen: true };
    const freeze = await reply([frozen, other]);
    expect(output("a")).toBe("resting");
    expect(output("picker")).toBe("true");
    expect(frozenAtDispatch()).toBe(true);
    expect(freeze.commits).toEqual(
      expect.arrayContaining(["a", "picker", "workspace"]),
    );
    expect(freeze.renders).not.toContain("b");
    expect(freeze.renders).not.toContain("agent");

    const changed = await reply([frozen, { ...other, state: "stopped" }]);
    expect(output("b")).toBe("resting");
    expect(output("agent")).toBe("stopped");
    const removed = await reply([frozen]);
    expect(output("b")).toBe("none");
    expect(output("agent")).toBe("");
    for (const delta of [changed, removed]) {
      expect(delta.renders).not.toContain("a");
      expect(delta.commits).toEqual([
        "agent",
        "b",
        "picker",
        "presence",
        "raw",
        "workspace",
      ]);
    }
    view.rerender(tree(HOST));
    expect(output("b")).toBe("resting");
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(requests + 4);
  },
);

describe("a live chat's host chip after another client stops its sandbox", () => {
  it("refreshes the cached awake registry so the real chip agrees with the stopped footer", async () => {
    const { binding, fetchRegisteredHosts, tree } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    const chat = render(tree());
    await waitFor(() =>
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Awake"),
    );
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);

    fetchRegisteredHosts.mockResolvedValueOnce(registry("stopped"));
    binding.auth.listSandboxes.mockResolvedValueOnce(listed("stopped"));
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree()));

    await waitFor(() => {
      expect(
        screen.getByText(
          /test-box is stopped · starts from a cold boot when you type/,
        ),
      ).toBeTruthy();
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Stopped");
    });
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });

  it("discards an initial in-flight awake registry answer after the lifecycle edge", async () => {
    const { binding, fetchRegisteredHosts, queryClient, tree } = setup();
    let finishInitial: (answer: HostListResponse) => void = () => {
      throw new Error("initial registry read has not started");
    };
    const initialAnswer = new Promise<HostListResponse>((resolve) => {
      finishInitial = resolve;
    });
    fetchRegisteredHosts
      .mockReturnValueOnce(initialAnswer)
      .mockResolvedValue(registry("stopped"));
    const chat = render(tree());
    await waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);
      expect(
        queryClient.getQueryData<SandboxListResponse>(
          sandboxQueryKeys.list(binding.auth, VIEWER),
        )?.sandboxes[0].state,
      ).toBe("awake");
    });
    const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
    const initialRead = queryClient.getQueryCache().find({
      queryKey: registryKey,
      exact: true,
    })?.promise;
    if (initialRead === undefined) throw new Error("expected initial read");
    // A canceled query rejects; the transport's old answer can still arrive.
    const initialSettled = initialRead.catch(() => undefined);

    binding.auth.listSandboxes.mockResolvedValueOnce(listed("stopped"));
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree()));
    await screen.findByText(
      /test-box is stopped · starts from a cold boot when you type/,
    );
    await act(async () => {
      finishInitial(registry("awake"));
      await initialAnswer;
      await initialSettled;
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Stopped");
      // Do not pass on a chip whose registry notification is still queued.
      expect(queryClient.getQueryData(registryKey)).toEqual(
        registry("stopped"),
      );
    });
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });
});
