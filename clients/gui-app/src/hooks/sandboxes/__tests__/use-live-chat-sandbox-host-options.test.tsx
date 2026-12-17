import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type {
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";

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
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [], isError: false, isLoading: false }),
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
  useSandboxDestroyBatch,
  type SandboxDestroyBatchRequest,
  type SandboxBatchResult,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { useSandboxPresses } from "@/hooks/sandboxes/use-sandbox-presses";
import { useTaskSandboxRows } from "@/hooks/sandboxes/use-task-sandbox-rows";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  useSandboxVerb,
  type SandboxVerbOutcome,
} from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import {
  NO_HOST_OPTION_REFUSALS,
  type HostPickIntent,
} from "@/components/settings/host-scope/host-option-model";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxLifecycleVerbFetchResult,
  SandboxVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";

function registry(state: HostSandboxState): HostListResponse {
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

function listed(state: SandboxSummary["state"]): SandboxListFetchResult {
  return { kind: "ok", response: { sandboxes: [testRow(state)] } };
}

function testRow(state: SandboxSummary["state"]): SandboxSummary {
  return sandboxSummaryFixture({
    hostId: HOST,
    displayName: "test-box",
    environmentId: PERSONAL_ENVIRONMENT_ID,
    state,
  });
}

vi.mock("@/hooks/epic/use-task-hosts-view", () => ({
  useTaskHostsView: (): TaskHostsView => ({
    kind: "hosts",
    hosts: [
      {
        hostId: HOST,
        label: "test-box",
        principal: { kind: "user", id: VIEWER },
        reach: "same_principal",
        sandboxEnd: null,
      },
    ],
  }),
}));

/** Real registry/list queries, host options, picker chip, and chat footer. */
function ChatHostStatus(props: { readonly intent: HostPickIntent }): ReactNode {
  const live = useLiveChatSandboxState("epic", "chat", HOST, true);
  const view = resolveChatSandbox(live.state, {
    reachable: live.reachable,
    ownedByViewer: true,
    environmentOwned: false,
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
        intent={props.intent}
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
      <ChatSandboxFooter line={view.line} />
      {/* The slot line takes the composer's place in the chat tile. */}
      {view.line?.place === "slot" ? <p>{view.line.text}</p> : null}
    </>
  );
}

interface SettingsPresses {
  readonly destroy: () => Promise<boolean>;
  readonly verb: (verb: SandboxLifecycleVerb) => Promise<SandboxVerbOutcome>;
  readonly batch: (
    request: SandboxDestroyBatchRequest,
  ) => Promise<readonly SandboxBatchResult[]>;
}

let settingsPresses: SettingsPresses | null = null;

function actions(): SettingsPresses {
  if (settingsPresses === null)
    throw new Error("Settings actions have not mounted");
  return settingsPresses;
}

function SettingsRowPresses(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const destroy = useSandboxDestroy(props.summary);
  const verb = useSandboxVerb(props.summary.id);
  const batch = useSandboxDestroyBatch();
  useEffect(() => {
    settingsPresses = {
      destroy: () => destroy.mutateAsync(),
      verb: (name) => verb.mutateAsync(name),
      batch: (request) => batch.mutateAsync(request),
    };
  }, [destroy, verb, batch]);
  return null;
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
        identity: useAuthStore.getState().contextMetadata?.userId ?? null,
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
  const row = testRow("awake");
  function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <RunnerHostContext value={runner}>{props.children}</RunnerHostContext>
      </QueryClientProvider>
    );
  }
  const tree = (intent: HostPickIntent) => (
    <Wrapper>
      <ChatHostStatus intent={intent} />
      <SettingsRowPresses summary={row} />
    </Wrapper>
  );
  const listKey = sandboxQueryKeys.list(binding.auth, VIEWER);
  const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
  const listInFlight = () =>
    queryClient.getQueryCache().find({ queryKey: listKey })?.promise;
  async function mount(intent: HostPickIntent) {
    const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
    const chat = render(tree(intent));
    await act(async () => {
      await Promise.all(
        [
          sandboxQueryKeys.list(binding.auth, userId),
          authQueryKeys.registeredHosts(binding.auth, userId),
        ].map((queryKey) =>
          Promise.resolve(
            queryClient.getQueryCache().find({ queryKey })?.promise,
          ),
        ),
      );
    });
    return chat;
  }
  return {
    binding,
    fetchRegisteredHosts,
    queryClient,
    tree,
    Wrapper,
    mount,
    row,
    listKey,
    registryKey,
    listInFlight,
  };
}

beforeEach(() => {
  notifyManager.setScheduler(queueMicrotask);
});

afterEach(() => {
  cleanup();
  notifyManager.setScheduler(defaultScheduler);
  vi.restoreAllMocks();
  sources.binding = null;
  sources.serving = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
  settingsPresses = null;
});

function heldRequest<T>() {
  const request = Promise.withResolvers<void>();
  const response = Promise.withResolvers<T>();
  return {
    started: request.promise,
    send: () => {
      request.resolve();
      return response.promise;
    },
    answer: response.resolve,
  };
}

async function startPress<T>(run: () => Promise<T>, started: Promise<void>) {
  const operation = Promise.withResolvers<T>();
  await act(async () => {
    void run().then(operation.resolve, operation.reject);
    await started;
  });
  return { done: operation.promise };
}

function chipWord(): string | null {
  return screen.getByTestId("settings-host-switcher-status").textContent;
}

describe("a sandbox verb pressed in Settings while the chat is open", () => {
  it("keeps Destroying after the answer until the list drops the row, even with an awake registry", async () => {
    const { binding, fetchRegisteredHosts, mount, listInFlight } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("pin");
    expect(chipWord()).toBe("Awake");
    const reads = binding.auth.listSandboxes.mock.calls.length;
    const destroy = heldRequest<SandboxVerbFetchResult>();
    binding.auth.destroySandbox.mockImplementationOnce(destroy.send);
    const { done } = await startPress(
      () => actions().destroy(),
      destroy.started,
    );

    expect(chipWord()).toBe("Destroying");
    expect(screen.getByText("Destroying test-box · pending")).toBeTruthy();
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads);

    const refetch = heldRequest<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementationOnce(refetch.send);
    await act(async () => {
      destroy.answer({ kind: "ok", settled: true });
      await done;
      await refetch.started;
    });
    expect(chipWord()).toBe("Destroying");
    expect(screen.getByText("Destroying test-box · pending")).toBeTruthy();

    await act(async () => {
      refetch.answer({ kind: "ok", response: { sandboxes: [] } });
      await listInFlight();
    });
    expect(screen.queryByTestId("settings-host-switcher-status")).toBeNull();
    expect(screen.queryByText("Destroying test-box · pending")).toBeNull();
  });

  it.each([
    { verb: "suspend", from: "awake", word: "Suspending" },
    { verb: "stop", from: "awake", word: "Stopping" },
    { verb: "resume", from: "stopped", word: "Resuming" },
    { verb: "start", from: "stopped", word: "Starting" },
  ] as const)(
    "moves the chip and the card on $verb while it is unanswered",
    async ({ verb, from, word }) => {
      const { binding, fetchRegisteredHosts, mount } = setup();
      fetchRegisteredHosts.mockResolvedValue(registry(from));
      binding.auth.listSandboxes.mockResolvedValue(listed(from));
      if (from === "stopped") {
        sources.serving = {
          ownerHostId: HOST,
          state: "at-rest",
          catchingUp: null,
        };
      }
      await mount("pin");
      expect(chipWord()).toBe(from === "awake" ? "Awake" : "Stopped");
      const answer = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(answer.send);

      const { done } = await startPress(
        () => actions().verb(verb),
        answer.started,
      );
      expect(chipWord()).toBe(word);
      expect(screen.getByText(`${word} test-box · pending`)).toBeTruthy();
      await act(async () => {
        answer.answer({ kind: "ok", settled: true, state: null });
        await done;
      });
    },
  );

  it("uses dispatch order for a pre-press read with the same timestamp and a later read after the clock rolls back", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const {
      binding,
      fetchRegisteredHosts,
      queryClient,
      listKey,
      registryKey,
      mount,
    } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("pin");
    const earlier = heldRequest<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementationOnce(earlier.send);
    const oldRead = queryClient.refetchQueries({ queryKey: listKey });
    await earlier.started;

    const suspend = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(suspend.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      suspend.started,
    );
    await act(async () => {
      earlier.answer(listed("suspended"));
      await oldRead;
    });
    expect(chipWord()).toBe("Suspending");
    expect(screen.getByText("Suspending test-box · pending")).toBeTruthy();

    clock.mockReturnValue(500);
    await act(async () => {
      binding.auth.listSandboxes.mockResolvedValue(listed("suspended"));
      fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
      await Promise.all([
        queryClient.refetchQueries({ queryKey: listKey }),
        queryClient.refetchQueries({ queryKey: registryKey }),
      ]);
    });
    expect(chipWord()).toBe("Suspended");
    expect(screen.queryByText("Suspending test-box · pending")).toBeNull();
    expect(screen.getByText(/test-box is suspended/)).toBeTruthy();

    await act(async () => {
      suspend.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
    });
  });

  it.each([
    { name: "refused", response: refusal(409, "sandbox_busy") },
    {
      name: "failed",
      response: { kind: "network-error", detail: "disconnected" },
    },
  ] as const)(
    "$name press returns the row to the server's state before the refetch answers",
    async ({ response }) => {
      const { binding, fetchRegisteredHosts, mount, listInFlight } = setup();
      fetchRegisteredHosts.mockResolvedValue(registry("awake"));
      await mount("pin");
      const suspend = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(suspend.send);
      const { done } = await startPress(
        () => actions().verb("suspend"),
        suspend.started,
      );
      expect(chipWord()).toBe("Suspending");
      const failed = expect(done).rejects.toThrow();

      const refetch = heldRequest<SandboxListFetchResult>();
      binding.auth.listSandboxes.mockImplementationOnce(refetch.send);
      await act(async () => {
        suspend.answer(response);
        await failed;
        await refetch.started;
      });
      expect(chipWord()).toBe("Awake");
      expect(screen.queryByText("Suspending test-box · pending")).toBeNull();
      await act(async () => {
        refetch.answer(listed("awake"));
        await listInFlight();
      });
    },
  );

  it("keeps the first batch target Destroying while the second request is still open", async () => {
    const { binding, fetchRegisteredHosts, mount, row, listInFlight } = setup();
    const first = { ...row, state: "suspended" } as const;
    const second = {
      ...first,
      id: "sbx_2",
      hostId: "second-host",
      displayName: "second",
    };
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [first, second] },
    });
    fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    await mount("pin");
    expect(chipWord()).toBe("Suspended");

    const firstDestroy = heldRequest<SandboxVerbFetchResult>();
    const secondDestroy = heldRequest<SandboxVerbFetchResult>();
    binding.auth.destroySandbox
      .mockImplementationOnce(firstDestroy.send)
      .mockImplementationOnce(secondDestroy.send);
    const { done } = await startPress(
      () =>
        actions().batch({
          startedBy: VIEWER,
          targets: [first, second].map(({ hostId, id, displayName }) => ({
            hostId,
            sandboxId: id,
            name: displayName,
          })),
        }),
      firstDestroy.started,
    );
    expect(chipWord()).toBe("Destroying");
    await act(async () => {
      firstDestroy.answer({ kind: "ok", settled: true });
      await secondDestroy.started;
    });
    expect(chipWord()).toBe("Destroying");
    expect(screen.getByText("Destroying test-box · pending")).toBeTruthy();

    await act(async () => {
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [] },
      });
      secondDestroy.answer({ kind: "ok", settled: true });
      await done;
      await listInFlight();
    });
    expect(screen.queryByTestId("settings-host-switcher-status")).toBeNull();
  });

  it("reads the pending press at a picker gesture and keeps task rows moving until the refetch lands", async () => {
    const { binding, fetchRegisteredHosts, mount, Wrapper, listInFlight } =
      setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("pin");
    const { result } = renderHook(
      () => ({
        hosts: useHostOptions(),
        task: useTaskSandboxRows("epic"),
      }),
      { wrapper: Wrapper },
    );
    expect(result.current.task.taskRows[0]?.state).toBe("awake");
    const readHosts = result.current.hosts.readHosts;
    const suspend = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(suspend.send);

    // The gesture reader was captured before the press. It reads the cache now.
    const { done } = await startPress(
      () => actions().verb("suspend"),
      suspend.started,
    );
    expect(
      readHosts().find((host) => host.hostId === HOST)?.sandbox?.state,
    ).toBe("suspending");
    expect(result.current.task.taskRows[0]?.state).toBe("suspending");

    fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    const refetch = heldRequest<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementationOnce(refetch.send);
    await act(async () => {
      suspend.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await refetch.started;
    });
    expect(chipWord()).toBe("Suspending");
    expect(result.current.task.taskRows[0]?.state).toBe("suspending");
    await act(async () => {
      refetch.answer(listed("suspended"));
      await listInFlight();
    });
    expect(chipWord()).toBe("Suspended");
    expect(result.current.task.taskRows[0]?.state).toBe("suspended");
  });

  it("ignores a sandbox press sent by the previous user", async () => {
    const { binding, fetchRegisteredHosts, mount, listInFlight } = setup();
    const other = "other-viewer";
    useAuthStore.setState({
      contextMetadata: { userId: other, username: "Other" },
    });
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("pin");
    const suspend = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(suspend.send);

    const { done } = await startPress(
      () => actions().verb("suspend"),
      suspend.started,
    );
    expect(chipWord()).toBe("Suspending");
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: VIEWER, username: "Viewer" },
      });
    });
    await act(async () => {
      await listInFlight();
    });
    expect(chipWord()).toBe("Awake");

    await act(async () => {
      suspend.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
    });
  });

  it("uses the newer press on a row even when the older one settles last", async () => {
    const { binding, fetchRegisteredHosts, mount, listInFlight } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("pin");
    const suspend = heldRequest<SandboxLifecycleVerbFetchResult>();
    const stop = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb
      .mockImplementationOnce(suspend.send)
      .mockImplementationOnce(stop.send);
    const first = await startPress(
      () => actions().verb("suspend"),
      suspend.started,
    );
    const second = await startPress(() => actions().verb("stop"), stop.started);
    expect(chipWord()).toBe("Stopping");

    const refetch = heldRequest<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementation(refetch.send);
    await act(async () => {
      stop.answer({ kind: "ok", settled: true, state: "stopped" });
      await second.done;
      await refetch.started;
    });
    expect(chipWord()).toBe("Stopping");
    fetchRegisteredHosts.mockResolvedValue(registry("stopped"));
    await act(async () => {
      suspend.answer({ kind: "ok", settled: true, state: "suspended" });
      await first.done;
    });
    expect(chipWord()).toBe("Stopping");
    expect(screen.getByText("Stopping test-box · pending")).toBeTruthy();
    await act(async () => {
      refetch.answer(listed("stopped"));
      await listInFlight();
    });
    expect(chipWord()).toBe("Stopped");
  });

  it("shows the registry's new frozen state after the list confirms Suspend", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      Wrapper,
      queryClient,
      registryKey,
      listInFlight,
    } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("pin");
    const { result } = renderHook(() => useHostOptions(), { wrapper: Wrapper });
    const suspend = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(suspend.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      suspend.started,
    );

    fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    binding.auth.listSandboxes.mockResolvedValue(listed("suspended"));
    await act(async () => {
      suspend.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await listInFlight();
    });
    expect(chipWord()).toBe("Suspended");

    fetchRegisteredHosts.mockResolvedValue({
      hosts: registry("awake").hosts.map((item) => ({
        ...item,
        sandboxFrozen: true,
      })),
    });
    await act(() => queryClient.refetchQueries({ queryKey: registryKey }));
    expect(
      result.current.hosts.find((host) => host.hostId === HOST)?.sandbox,
    ).toMatchObject({
      state: "awake",
      frozen: true,
      summary: { state: "suspended" },
    });
    expect(
      result.current.readHosts().find((host) => host.hostId === HOST)?.sandbox,
    ).toMatchObject({ state: "awake", frozen: true });
  });

  it("keeps the Settings Browse row Resuming when the list reaches Awake ahead of the offline registry", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      queryClient,
      registryKey,
      listKey,
      listInFlight,
    } = setup();
    const computers = registry("awake").hosts.flatMap((host) =>
      Array.from({ length: 4 }, (_, index) => ({
        ...host,
        kind: "personal" as const,
        hostId: `computer-${index}`,
        displayName: `Computer ${index}`,
      })),
    );
    function reportRegistry(answer: HostListResponse): void {
      fetchRegisteredHosts.mockResolvedValue({
        hosts: [...answer.hosts, ...computers],
      });
    }
    binding.auth.listSandboxes.mockResolvedValue(listed("suspended"));
    reportRegistry(registry("suspended"));
    await mount("view");
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    fireEvent.change(
      screen.getByPlaceholderText("Search computers and sandboxes"),
      {
        target: { value: "test-box" },
      },
    );
    const browseRow = () =>
      screen.getByTestId(`settings-host-switcher-option-${HOST}`).textContent;
    expect(browseRow()).toContain("Suspended");

    const resume = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(resume.send);
    const { done } = await startPress(
      () => actions().verb("resume"),
      resume.started,
    );
    expect(browseRow()).toContain("Resuming");

    reportRegistry({
      hosts: registry("resuming").hosts.map((item) => ({
        ...item,
        status: { ...item.status, connectivity: "offline" },
      })),
    });
    binding.auth.listSandboxes.mockResolvedValue(listed("awake"));
    await act(async () => {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: registryKey }),
        queryClient.refetchQueries({ queryKey: listKey }),
      ]);
    });
    expect(browseRow()).toContain("Resuming");

    reportRegistry(registry("awake"));
    await act(async () => {
      resume.answer({ kind: "ok", settled: true, state: "awake" });
      await done;
      await listInFlight();
    });
    expect(browseRow()).toContain("Awake");
  });

  it("keeps the live press selection identical when an unrelated mutation starts and settles", async () => {
    const { binding, fetchRegisteredHosts, mount, Wrapper } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("pin");
    const unrelated = heldRequest<string>();
    const { result } = renderHook(
      () => ({
        presses: useSandboxPresses(),
        unrelated: useMutation({
          mutationKey: ["unrelated"],
          mutationFn: unrelated.send,
        }),
      }),
      { wrapper: Wrapper },
    );
    const suspend = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(suspend.send);
    const sandboxPress = await startPress(
      () => actions().verb("suspend"),
      suspend.started,
    );
    const selected = result.current.presses;

    const { done } = await startPress(
      () => result.current.unrelated.mutateAsync(),
      unrelated.started,
    );
    expect(result.current.unrelated.isPending).toBe(true);
    expect(result.current.presses).toBe(selected);
    await act(async () => {
      unrelated.answer("done");
      await done;
    });
    expect(result.current.unrelated.isSuccess).toBe(true);
    expect(result.current.presses).toBe(selected);

    await act(async () => {
      suspend.answer({ kind: "ok", settled: true, state: "suspended" });
      await sandboxPress.done;
    });
  });
});

describe("a live chat's host chip after another client stops its sandbox", () => {
  it("refreshes the cached awake registry so the real chip agrees with the stopped footer", async () => {
    const { binding, fetchRegisteredHosts, tree } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    const chat = render(tree("pin"));
    await waitFor(() =>
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Awake"),
    );
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);

    fetchRegisteredHosts.mockResolvedValueOnce(registry("stopped"));
    binding.auth.listSandboxes.mockResolvedValueOnce(listed("stopped"));
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree("pin")));

    await waitFor(() => {
      expect(
        screen.getByText(/test-box is stopped · your next message starts it/),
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
    const chat = render(tree("pin"));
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
    act(() => chat.rerender(tree("pin")));
    await screen.findByText(
      /test-box is stopped · your next message starts it/,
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
