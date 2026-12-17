import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  queryOptions,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type {
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type {
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxCostFixture, sandboxSummaryFixture } from "./sandbox-fixtures";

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
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import {
  useAutomationTerminalReadinessFailed,
  type AutomationTerminalAttempt,
} from "@/components/home/terminal-panel/use-automation-terminal-readiness";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import type {
  SandboxListResponse,
  SandboxLifecycleVerb,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  useSandboxVerb,
  type SandboxVerbOutcome,
} from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  useSandboxDestroyBatch,
  type SandboxDestroyBatchRequest,
  type SandboxBatchResult,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { useTaskSandboxRows } from "@/hooks/sandboxes/use-task-sandbox-rows";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import { useSandboxCostsObserver } from "@/hooks/sandboxes/use-refresh-sandbox-costs";
import { useSandboxCost } from "@/hooks/sandboxes/use-sandbox-cost-query";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import {
  sandboxListReadSentAt,
  sandboxListReadSequence,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";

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

function testRow(state: HostSandboxState): SandboxSummary {
  return sandboxSummaryFixture({
    hostId: HOST,
    displayName: "test-box",
    environmentId: PERSONAL_ENVIRONMENT_ID,
    state,
  });
}

function listed(
  state: HostSandboxState,
): Extract<SandboxListFetchResult, { kind: "ok" }> {
  return { kind: "ok", response: { sandboxes: [testRow(state)] } };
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
function ChatHostStatus(): ReactNode {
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
      <ChatSandboxFooter line={view.line} />
      {view.line?.place === "slot" ? <p>{view.line.text}</p> : null}
      <output data-testid="chat-composer-mode">{view.composer.kind}</output>
    </>
  );
}

interface SandboxActions {
  readonly verb: (verb: SandboxLifecycleVerb) => Promise<SandboxVerbOutcome>;
  readonly destroy: () => Promise<boolean>;
  readonly batch: (
    request: SandboxDestroyBatchRequest,
  ) => Promise<readonly SandboxBatchResult[]>;
}

let sandboxActions: SandboxActions | null = null;

function actions(): SandboxActions {
  if (sandboxActions === null)
    throw new Error("Sandbox actions have not mounted");
  return sandboxActions;
}

function ActionAndTaskProbe(): ReactNode {
  const verb = useSandboxVerb(testRow("awake").id);
  const destroy = useSandboxDestroy(testRow("awake"));
  const batch = useSandboxDestroyBatch();
  const task = useTaskSandboxRows("epic");
  useEffect(() => {
    sandboxActions = {
      verb: (name) => verb.mutateAsync(name),
      destroy: () => destroy.mutateAsync(),
      batch: (request) => batch.mutateAsync(request),
    };
  }, [verb, destroy, batch]);
  return (
    <output data-testid="task-sandbox-state">{task.taskRows[0]?.state}</output>
  );
}

function TerminalReadinessProbe(props: {
  readonly attempt: AutomationTerminalAttempt;
}): ReactNode {
  const failed = useAutomationTerminalReadinessFailed(props.attempt);
  return (
    <output data-testid="terminal-attempt">
      {failed ? "failed" : "waiting"}
    </output>
  );
}

function DetailCostReader(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const operation = useSandboxOperation(props.summary.id);
  useSandboxCost(props.summary, false);
  return <output>{operation?.kind}</output>;
}

function CostReaders(props: {
  readonly auth: object;
  readonly fetchAuthenticatedUser: () => Promise<AuthenticatedUser | null>;
}): ReactNode {
  useSandboxCosts();
  useSandboxCostsObserver();
  useQuery(
    queryOptions({
      queryKey: authQueryKeys.user(props.auth),
      queryFn: props.fetchAuthenticatedUser,
    }),
  );
  const summary = useSandboxList().data?.sandboxes.find(
    (row) => row.hostId === HOST,
  );
  return summary === undefined ? null : <DetailCostReader summary={summary} />;
}

function heldRequest<T>() {
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<T>();
  return {
    started: requested.promise,
    send: () => {
      requested.resolve();
      return response.promise;
    },
    answer: response.resolve,
  };
}

async function startPress<T>(run: () => Promise<T>, started: Promise<void>) {
  const completion = Promise.withResolvers<T>();
  await act(async () => {
    void run().then(completion.resolve, completion.reject);
    await Promise.race([started, completion.promise]);
  });
  return { done: completion.promise };
}

function chipWord(): string | null {
  return screen.getByTestId("settings-host-switcher-status").textContent;
}

function taskWord(): string | null {
  return screen.getByTestId("task-sandbox-state").textContent;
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
  const costs: UserSandboxCost = {
    sandboxes: [],
    awakeBurnMillicreditsPerHour: 0,
    todayYoursMillicredits: 0,
    todayByEnvironment: [],
  };
  const getSandboxCosts = vi.fn(() =>
    Promise.resolve({ kind: "ok" as const, costs }),
  );
  const getSandboxCost = vi.fn((sandboxId: string) =>
    Promise.resolve({
      kind: "ok" as const,
      cost: sandboxCostFixture({ sandboxId }),
    }),
  );
  const fetchAuthenticatedUser = vi.fn<() => Promise<AuthenticatedUser | null>>(
    () => Promise.resolve(null),
  );
  const binding = {
    ...fake,
    auth: {
      ...fake.auth,
      currentAuthEra: (): AuthEra => ({
        identity: VIEWER,
        credentialGeneration: 1,
      }),
      fetchRegisteredHosts,
      getSandboxCosts,
      getSandboxCost,
      fetchAuthenticatedUser,
    },
    directory: { ...fake.directory, getLocalEntry: () => null },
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
  const tree = (children: ReactNode) => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runner}>
        <ChatHostStatus />
        <ActionAndTaskProbe />
        {children}
      </RunnerHostContext>
    </QueryClientProvider>
  );
  const listKey = sandboxQueryKeys.list(binding.auth, VIEWER);
  const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
  const costKey = sandboxQueryKeys.costs(binding.auth, VIEWER);
  const detailCostKey = sandboxQueryKeys.cost(
    binding.auth,
    VIEWER,
    testRow("awake").id,
  );
  const userKey = authQueryKeys.user(binding.auth);

  async function settleReads(
    ...keys: readonly (readonly unknown[])[]
  ): Promise<void> {
    await Promise.all(
      keys.map((queryKey) =>
        Promise.resolve(
          queryClient.getQueryCache().find({ queryKey, exact: true })?.promise,
        ),
      ),
    );
  }

  async function mount(withCosts: boolean) {
    const view = render(
      tree(
        withCosts ? (
          <CostReaders
            auth={binding.auth}
            fetchAuthenticatedUser={fetchAuthenticatedUser}
          />
        ) : null,
      ),
    );
    await act(() => settleReads(listKey, registryKey, costKey, userKey));
    if (withCosts) await act(() => settleReads(detailCostKey));
    return view;
  }

  return {
    binding,
    fetchRegisteredHosts,
    queryClient,
    tree,
    mount,
    settleReads,
    listKey,
    registryKey,
    costKey,
    detailCostKey,
    userKey,
  };
}

beforeEach(() => {
  notifyManager.setScheduler(queueMicrotask);
});

afterEach(() => {
  cleanup();
  notifyManager.setScheduler(defaultScheduler);
  sandboxActions = null;
  sources.binding = null;
  sources.serving = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

describe("a live chat's host chip after another client stops its sandbox", () => {
  it("refreshes the cached awake registry so the real chip agrees with the stopped footer", async () => {
    const { binding, fetchRegisteredHosts, tree } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    const chat = render(tree(null));
    await waitFor(() =>
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Awake"),
    );
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);

    fetchRegisteredHosts.mockResolvedValueOnce(registry("stopped"));
    binding.auth.listSandboxes.mockResolvedValueOnce(listed("stopped"));
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree(null)));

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
    const chat = render(tree(null));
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
    act(() => chat.rerender(tree(null)));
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

describe("a sandbox press in the shared list caches", () => {
  it.each([
    { verb: "suspend", from: "awake", state: "suspending", word: "Suspending" },
    { verb: "stop", from: "awake", state: "stopping", word: "Stopping" },
    { verb: "resume", from: "suspended", state: "resuming", word: "Resuming" },
    { verb: "start", from: "stopped", state: "starting", word: "Starting" },
    { verb: "destroy", from: "awake", state: "destroying", word: "Destroying" },
  ] as const)(
    "shows $state in the picker, chat and task while $verb is unanswered",
    async ({ verb, from, state, word }) => {
      const {
        binding,
        fetchRegisteredHosts,
        mount,
        queryClient,
        listKey,
        registryKey,
        settleReads,
      } = setup();
      const response = listed(from);
      binding.auth.listSandboxes.mockResolvedValue(response);
      fetchRegisteredHosts.mockResolvedValue(registry(from));
      await mount(false);
      const composer = screen.getByTestId("chat-composer-mode").textContent;

      const initial = queryClient.getQueryData<SandboxListResponse>(listKey);
      const sentAt = sandboxListReadSentAt(initial);
      const sequence =
        initial === undefined ? null : sandboxListReadSequence(initial);
      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      const destroy = heldRequest<SandboxVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      binding.auth.destroySandbox.mockImplementationOnce(destroy.send);
      const running =
        verb === "destroy"
          ? await startPress(() => actions().destroy(), destroy.started)
          : await startPress(() => actions().verb(verb), request.started);
      expect(chipWord()).toBe(word);
      expect(screen.getByText(`${word} test-box · pending`)).toBeTruthy();
      expect(taskWord()).toBe(state);
      expect(screen.getByTestId("chat-composer-mode").textContent).toBe(
        composer,
      );
      const current = queryClient.getQueryData<SandboxListResponse>(listKey);
      expect(sentAt).not.toBeNull();
      expect(sandboxListReadSentAt(current)).toBe(sentAt);
      expect(
        current === undefined ? null : sandboxListReadSequence(current),
      ).toBe(sequence);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (verb === "destroy") destroy.answer({ kind: "ok", settled: true });
        else request.answer({ kind: "ok", settled: false, state });
        await running.done;
        await settleReads(listKey, registryKey);
      });
    },
  );

  it("keeps the transport's list answer and unchanged row identities", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      queryClient,
      listKey,
      registryKey,
      settleReads,
    } = setup();
    const other = sandboxSummaryFixture({
      id: "other",
      hostId: "other",
      state: "awake",
    });
    const list = { sandboxes: [testRow("awake"), other] };
    const initialHosts = registry("awake");
    const otherHost = { ...initialHosts.hosts[0], hostId: other.hostId };
    const hosts = { hosts: [...initialHosts.hosts, otherHost] };
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: list,
    });
    fetchRegisteredHosts.mockResolvedValue(hosts);
    await mount(false);
    expect(queryClient.getQueryData(listKey)).toBe(list);
    expect(queryClient.getQueryData(registryKey)).toBe(hosts);
    const request = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      request.started,
    );
    const current = queryClient.getQueryData<SandboxListResponse>(listKey);
    expect(current?.sandboxes[0]).not.toBe(list.sandboxes[0]);
    expect(current?.sandboxes[1]).toBe(other);
    const registered = queryClient.getQueryData<HostListResponse>(registryKey);
    expect(registered?.hosts[0]).not.toBe(hosts.hosts[0]);
    expect(registered?.hosts[1]).toBe(otherHost);
    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await settleReads(listKey, registryKey);
    });
  });

  it("holds a Resume through out-of-order list and registry answers, including an awake list with an offline resuming registry", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      queryClient,
      listKey,
      registryKey,
      settleReads,
    } = setup();
    const waiting: SandboxSummary = {
      ...testRow("suspended"),
      capacityWaitSupported: true,
    };
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [waiting] },
    });
    fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    await mount(false);
    const wake = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(wake.send);
    const { done } = await startPress(
      () => actions().verb("resume"),
      wake.started,
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledWith(
      waiting.id,
      "resume",
      { gesture: null, waitForCapacity: true },
      expect.any(Number),
    );

    binding.auth.listSandboxes.mockResolvedValueOnce(listed("resuming"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: listKey, exact: true }),
    );
    fetchRegisteredHosts.mockResolvedValueOnce(registry("suspended"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: registryKey, exact: true }),
    );
    expect(
      queryClient.getQueryData<HostListResponse>(registryKey)?.hosts[0]
        .sandboxState,
    ).toBe("resuming");
    expect(chipWord()).toBe("Resuming");

    fetchRegisteredHosts.mockResolvedValueOnce({
      hosts: registry("resuming").hosts.map((host) => ({
        ...host,
        status: { ...host.status, connectivity: "offline" },
      })),
    });
    await act(() =>
      queryClient.refetchQueries({ queryKey: registryKey, exact: true }),
    );
    binding.auth.listSandboxes.mockResolvedValueOnce(listed("suspended"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: listKey, exact: true }),
    );
    expect(taskWord()).toBe("resuming");

    binding.auth.listSandboxes.mockResolvedValue(listed("awake"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: listKey, exact: true }),
    );
    expect(taskWord()).toBe("awake");
    expect(chipWord()).toBe("Resuming");
    expect(screen.queryByText("Resuming test-box · pending")).toBeNull();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await act(async () => {
      wake.answer({ kind: "ok", settled: true, state: "awake" });
      await done;
      await settleReads(listKey, registryKey);
    });
    expect(chipWord()).toBe("Awake");
  });

  it.each([
    { name: "refused", failure: refusal(409, "sandbox_busy") },
    {
      name: "failed",
      failure: { kind: "network-error", detail: "disconnected" },
    },
  ] as const)(
    "restores the server's latest row and registry as soon as a $name press settles",
    async ({ failure }) => {
      const {
        binding,
        fetchRegisteredHosts,
        mount,
        queryClient,
        listKey,
        registryKey,
        settleReads,
      } = setup();
      fetchRegisteredHosts.mockResolvedValue(registry("awake"));
      await mount(false);
      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      const { done } = await startPress(
        () => actions().verb("suspend"),
        request.started,
      );
      expect(taskWord()).toBe("suspending");
      const latest = { ...testRow("released"), displayName: "renamed" };
      binding.auth.listSandboxes.mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [latest] },
      });
      fetchRegisteredHosts.mockResolvedValueOnce(registry("released"));
      await act(async () => {
        await Promise.all([
          queryClient.refetchQueries({ queryKey: listKey, exact: true }),
          queryClient.refetchQueries({ queryKey: registryKey, exact: true }),
        ]);
      });
      const listRefresh = heldRequest<SandboxListFetchResult>();
      const registryRefresh = heldRequest<HostListResponse>();
      binding.auth.listSandboxes.mockImplementationOnce(listRefresh.send);
      fetchRegisteredHosts.mockImplementationOnce(registryRefresh.send);
      const rejected = expect(done).rejects.toThrow();
      await act(async () => {
        request.answer(failure);
        await rejected;
        await Promise.all([listRefresh.started, registryRefresh.started]);
      });
      expect(taskWord()).toBe("released");
      expect(
        queryClient.getQueryData<SandboxListResponse>(listKey)?.sandboxes[0],
      ).toBe(latest);
      expect(
        queryClient.getQueryData<HostListResponse>(registryKey)?.hosts[0]
          .sandboxState,
      ).toBe("released");
      await act(async () => {
        listRefresh.answer(listed("released"));
        registryRefresh.answer(registry("released"));
        await settleReads(listKey, registryKey);
      });
    },
  );

  it("keeps an automation terminal attempt waiting when a fresh list lands during a refused Destroy", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      queryClient,
      tree,
      settleReads,
      listKey,
      registryKey,
    } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    const attempt: AutomationTerminalAttempt = {
      userId: VIEWER,
      hostId: HOST,
      sandboxId: testRow("awake").id,
      terminalId: "automation-terminal",
      startedAt: Date.now() - 1,
      knownSandbox: true,
    };
    render(tree(<TerminalReadinessProbe attempt={attempt} />));
    await act(() => settleReads(listKey, registryKey));
    const destroy = heldRequest<SandboxVerbFetchResult>();
    binding.auth.destroySandbox.mockImplementationOnce(destroy.send);
    const { done } = await startPress(
      () => actions().destroy(),
      destroy.started,
    );

    binding.auth.listSandboxes.mockResolvedValueOnce(listed("awake"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: listKey, exact: true }),
    );
    expect(taskWord()).toBe("destroying");
    expect(screen.getByTestId("terminal-attempt").textContent).toBe("waiting");

    const rejected = expect(done).rejects.toThrow();
    await act(async () => {
      destroy.answer(refusal(409, "sandbox_busy"));
      await rejected;
      await settleReads(listKey, registryKey);
    });
    expect(taskWord()).toBe("awake");
    expect(screen.getByTestId("terminal-attempt").textContent).toBe("waiting");
  });

  it("keeps the newer press when the older one fails", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      settleReads,
      listKey,
      registryKey,
    } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount(false);
    const older = heldRequest<SandboxLifecycleVerbFetchResult>();
    const newer = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb
      .mockImplementationOnce(older.send)
      .mockImplementationOnce(newer.send);
    const first = await startPress(
      () => actions().verb("suspend"),
      older.started,
    );
    const second = await startPress(
      () => actions().verb("stop"),
      newer.started,
    );
    const rejected = expect(first.done).rejects.toThrow();
    await act(async () => {
      older.answer(refusal(409, "sandbox_busy"));
      await rejected;
      await settleReads(listKey, registryKey);
    });
    expect(chipWord()).toBe("Stopping");
    expect(taskWord()).toBe("stopping");
    await act(async () => {
      newer.answer({ kind: "ok", settled: true, state: "stopped" });
      await second.done;
    });
  });

  it("keeps the first idle target destroying while the next batch request is open", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      settleReads,
      listKey,
      registryKey,
    } = setup();
    const first = testRow("suspended");
    const second = {
      ...first,
      id: "second",
      hostId: "second",
      displayName: "second",
    };
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [first, second] },
    });
    fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    await mount(false);
    const firstDestroy = heldRequest<SandboxVerbFetchResult>();
    const secondDestroy = heldRequest<SandboxVerbFetchResult>();
    binding.auth.destroySandbox
      .mockImplementationOnce(firstDestroy.send)
      .mockImplementationOnce(secondDestroy.send);
    const { done } = await startPress(
      () =>
        actions().batch({
          startedBy: VIEWER,
          targets: [first, second].map(({ id, hostId, displayName }) => ({
            sandboxId: id,
            hostId,
            name: displayName,
          })),
        }),
      firstDestroy.started,
    );
    await act(async () => {
      firstDestroy.answer({ kind: "ok", settled: true });
      await secondDestroy.started;
    });
    expect(chipWord()).toBe("Destroying");
    expect(taskWord()).toBe("destroying");
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    fetchRegisteredHosts.mockResolvedValue({ hosts: [] });
    await act(async () => {
      secondDestroy.answer({ kind: "ok", settled: true });
      await done;
      await settleReads(listKey, registryKey);
    });
    expect(taskWord()).toBe("");
  });

  it.each([
    { verb: "suspend", from: "awake", to: "suspended" },
    { verb: "resume", from: "suspended", to: "awake" },
  ] as const)(
    "sends $verb reads at settlement and when the real list changes",
    async ({ verb, from, to }) => {
      const {
        binding,
        fetchRegisteredHosts,
        mount,
        settleReads,
        listKey,
        registryKey,
        costKey,
        detailCostKey,
        userKey,
      } = setup();
      binding.auth.listSandboxes.mockResolvedValue(listed(from));
      fetchRegisteredHosts.mockResolvedValue(registry(from));
      await mount(true);
      const counts = () => ({
        verbs: binding.auth.runSandboxVerb.mock.calls.length,
        list: binding.auth.listSandboxes.mock.calls.length,
        registry: fetchRegisteredHosts.mock.calls.length,
        costs: binding.auth.getSandboxCosts.mock.calls.length,
        detailCost: binding.auth.getSandboxCost.mock.calls.length,
        account: binding.auth.fetchAuthenticatedUser.mock.calls.length,
      });
      expect(counts()).toEqual({
        verbs: 0,
        list: 1,
        registry: 1,
        costs: 1,
        detailCost: 1,
        account: 1,
      });
      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      const { done } = await startPress(
        () => actions().verb(verb),
        request.started,
      );
      expect(counts()).toEqual({
        verbs: 1,
        list: 1,
        registry: 1,
        costs: 1,
        detailCost: 1,
        account: 1,
      });

      const refresh = heldRequest<SandboxListFetchResult>();
      binding.auth.listSandboxes.mockImplementationOnce(refresh.send);
      fetchRegisteredHosts.mockResolvedValue(registry(to));
      await act(async () => {
        request.answer({ kind: "ok", settled: true, state: to });
        await done;
        await refresh.started;
        await settleReads(costKey, detailCostKey, userKey);
      });
      expect(counts()).toEqual({
        verbs: 1,
        list: 2,
        registry: 2,
        costs: 2,
        detailCost: 1,
        account: 1,
      });
      await act(async () => {
        refresh.answer(listed(to));
        await settleReads(listKey, registryKey);
      });
      await act(() => settleReads(costKey, detailCostKey, userKey));
      expect(chipWord()).toBe(to === "awake" ? "Awake" : "Suspended");
      expect(counts()).toEqual({
        verbs: 1,
        list: 2,
        registry: 2,
        costs: 3,
        detailCost: 2,
        account: 2,
      });
    },
  );

  it("keeps the last moving state while the successful press's lists are held", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      settleReads,
      listKey,
      registryKey,
    } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount(false);
    const request = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      request.started,
    );
    const list = heldRequest<SandboxListFetchResult>();
    const registryRead = heldRequest<HostListResponse>();
    binding.auth.listSandboxes.mockImplementationOnce(list.send);
    fetchRegisteredHosts.mockImplementationOnce(registryRead.send);
    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await Promise.all([list.started, registryRead.started]);
    });
    expect(chipWord()).toBe("Suspending");
    expect(taskWord()).toBe("suspending");
    expect(screen.getByText("Suspending test-box · pending")).toBeTruthy();

    await act(async () => {
      list.answer(listed("suspended"));
      registryRead.answer(registry("suspended"));
      await settleReads(listKey, registryKey);
    });
    expect(chipWord()).toBe("Suspended");
  });
});
