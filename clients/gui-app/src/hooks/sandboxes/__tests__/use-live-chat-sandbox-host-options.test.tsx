import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  defaultScheduler,
  MutationObserver,
  notifyManager,
  QueryClient,
  QueryClientProvider,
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
  useHostDirectoryList: () => ({
    data: emptyDirectory,
    isError: false,
    isLoading: false,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
const emptyDirectory: readonly [] = [];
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
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import {
  resolveChatSandbox,
  type ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";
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
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import { useChatAgentSandboxes } from "@/hooks/sandboxes/use-chat-agent-sandboxes";
import { ChatSandboxesPanel } from "@/components/chat/chat-sandboxes-panel";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { SandboxUsageDetail } from "@/components/sandboxes/sandbox-usage-detail";
import { sandboxDisplayState } from "@/hooks/sandboxes/sandbox-press-labels";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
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
    createdByTaskId: "epic",
    createdByAgentId: "chat",
  });
}

function listed(
  state: HostSandboxState,
): Extract<SandboxListFetchResult, { kind: "ok" }> {
  return { kind: "ok", response: { sandboxes: [testRow(state)] } };
}

const taskHosts: TaskHostsView = {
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
};
vi.mock("@/hooks/epic/use-task-hosts-view", () => ({
  useTaskHostsView: () => taskHosts,
}));

function LiveChatStatus(): ReactNode {
  const live = useLiveChatSandboxState("epic", "chat", HOST, true);
  return <ChatLine state={live.state} reachable={live.reachable} />;
}
function ExistingChatStatus(): ReactNode {
  const state = useChatSandboxState("epic", HOST, false);
  return <ChatLine state={state} reachable={false} />;
}
function ChatLine(props: {
  readonly state: ChatSandboxState;
  readonly reachable: boolean;
}): ReactNode {
  const view = resolveChatSandbox(props.state, {
    reachable: props.reachable,
    ownedByViewer: true,
    environmentOwned: false,
  });
  return (
    <section aria-label="Chat status">
      <ChatSandboxFooter line={view.line} />
      {view.line?.place === "slot" ? <p>{view.line.text}</p> : null}
      <output data-testid="chat-composer-mode">{view.composer.kind}</output>
    </section>
  );
}

function PickerStatus(): ReactNode {
  const options = useHostOptions();
  useEffect(() => {
    currentHosts = options;
  }, [options]);
  return (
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
let currentHosts: HostOptions | null = null;
let currentCards: readonly SandboxSummary[] = [];
let currentTaskRows: readonly SandboxSummary[] = [];

function hosts(): HostOptions {
  if (currentHosts === null) throw new Error("Picker has not mounted");
  return currentHosts;
}

function actions(): SandboxActions {
  if (sandboxActions === null)
    throw new Error("Sandbox actions have not mounted");
  return sandboxActions;
}

function renderAgentSandboxRow(summary: SandboxSummary): ReactNode {
  return (
    <LiveSandboxStatusRow
      summary={summary}
      density="row"
      creatingSince={null}
      readOnly={false}
      className={undefined}
      testId="live-sandbox-card"
    />
  );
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
  const cards = useChatAgentSandboxes("epic", "chat", false, true);
  useEffect(() => {
    currentTaskRows = task.taskRows;
    currentCards = cards;
  }, [cards, task.taskRows]);
  return (
    <>
      <ChatSandboxesPanel
        sandboxes={cards}
        row={renderAgentSandboxRow}
        scrollRegionMaxHeightClass="max-h-40"
        separated={false}
      />
      <SandboxUsageDetail
        epicId="epic"
        sandboxId="unselected"
        taskData={task}
      />
    </>
  );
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
  const row = within(screen.getByRole("complementary")).queryByRole("button");
  return row?.lastElementChild?.textContent ?? null;
}

function setup() {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
  sources.serving = { ownerHostId: HOST, state: "live", catchingUp: null };
  const fake = createFakeSandboxBinding();
  fake.auth.getSandbox.mockResolvedValue(refusal(404, "sandbox_not_found"));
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
      fetchAuthenticatedUser,
    },
    directory: {
      ...fake.directory,
      getLocalEntry: () => null,
      snapshot: () => emptyDirectory,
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
  const tree = (chat: "live" | "existing") => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runner}>
        <PickerStatus />
        {chat === "live" ? <LiveChatStatus /> : <ExistingChatStatus />}
        <ActionAndTaskProbe />
      </RunnerHostContext>
    </QueryClientProvider>
  );
  const listKey = sandboxQueryKeys.list(binding.auth, VIEWER);
  const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
  async function settleReads(
    ...keys: readonly (readonly unknown[])[]
  ): Promise<void> {
    await Promise.allSettled(
      keys.map((queryKey) =>
        Promise.resolve(
          queryClient.getQueryCache().find({ queryKey, exact: true })?.promise,
        ),
      ),
    );
  }

  async function mount(chat: "live" | "existing") {
    const view = render(tree(chat));
    await act(() => settleReads(listKey, registryKey));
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
  };
}

beforeEach(() => {
  notifyManager.setScheduler(queueMicrotask);
});

afterEach(() => {
  cleanup();
  notifyManager.setScheduler(defaultScheduler);
  sandboxActions = null;
  currentHosts = null;
  currentCards = [];
  currentTaskRows = [];
  sources.binding = null;
  sources.serving = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

describe("a live chat's host chip after another client stops its sandbox", () => {
  it("refreshes the cached awake registry so the real chip agrees with the stopped footer", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      tree,
      listKey,
      registryKey,
      settleReads,
    } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    const chat = await mount("live");
    expect(chipWord()).toBe("Awake");
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);

    const list = heldRequest<SandboxListFetchResult>();
    const registered = heldRequest<HostListResponse>();
    fetchRegisteredHosts.mockImplementationOnce(registered.send);
    binding.auth.listSandboxes.mockImplementationOnce(list.send);
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree("live")));
    await Promise.all([list.started, registered.started]);
    await act(async () => {
      list.answer(listed("stopped"));
      registered.answer(registry("stopped"));
      await settleReads(listKey, registryKey);
    });
    expect(
      screen.getByText(/test-box is stopped · your next message starts it/),
    ).toBeTruthy();
    expect(chipWord()).toBe("Stopped");
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });

  it("discards an initial in-flight awake registry answer after the lifecycle edge", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      queryClient,
      tree,
      listKey,
      registryKey,
      settleReads,
    } = setup();
    const initial = heldRequest<HostListResponse>();
    const registered = heldRequest<HostListResponse>();
    fetchRegisteredHosts
      .mockImplementationOnce(initial.send)
      .mockImplementationOnce(registered.send);
    const chat = render(tree("live"));
    await initial.started;
    await act(() => settleReads(listKey));
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);
    expect(
      queryClient.getQueryData<SandboxListResponse>(listKey)?.sandboxes[0]
        .state,
    ).toBe("awake");
    const initialRead = queryClient.getQueryCache().find({
      queryKey: registryKey,
      exact: true,
    })?.promise;
    if (initialRead === undefined) throw new Error("expected initial read");
    // A canceled query rejects; the transport's old answer can still arrive.
    const initialSettled = initialRead.catch(() => undefined);

    const list = heldRequest<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementationOnce(list.send);
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree("live")));
    await Promise.all([list.started, registered.started]);
    await act(async () => {
      list.answer(listed("stopped"));
      registered.answer(registry("stopped"));
      initial.answer(registry("awake"));
      await initialSettled;
      await settleReads(listKey, registryKey);
    });
    expect(
      screen.getByText(/test-box is stopped · your next message starts it/),
    ).toBeTruthy();
    expect(chipWord()).toBe("Stopped");
    expect(queryClient.getQueryData(registryKey)).toEqual(registry("stopped"));
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });
});

describe("a sandbox press in rendered labels", () => {
  it("shows a confirmed registry destination while the sandbox list is still at the old state", async () => {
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
    await mount("live");
    const request = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      request.started,
    );
    expect(chipWord()).toBe("Suspending");

    fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: registryKey, exact: true }),
    );
    expect(chipWord()).toBe("Suspended");
    expect(taskWord()).toBe("Suspending");

    await act(async () => {
      binding.auth.listSandboxes.mockResolvedValue(listed("suspended"));
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await settleReads(listKey, registryKey);
    });
  });

  it.each([
    { verb: "suspend", from: "awake", state: "suspending", word: "Suspending" },
    { verb: "stop", from: "awake", state: "stopping", word: "Stopping" },
    { verb: "resume", from: "suspended", state: "resuming", word: "Resuming" },
    { verb: "start", from: "stopped", state: "starting", word: "Starting" },
    { verb: "destroy", from: "awake", state: "destroying", word: "Destroying" },
  ] as const)(
    "labels the picker, existing chat line, agent card and task row as $state while $verb is open",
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
      const registered = registry(from);
      binding.auth.listSandboxes.mockResolvedValue(response);
      fetchRegisteredHosts.mockResolvedValue(registered);
      await mount("existing");
      fireEvent.click(screen.getByRole("button", { name: /Sandboxes/ }));
      const composer = screen.getByTestId("chat-composer-mode").textContent;
      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      const destroy = heldRequest<SandboxVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      binding.auth.destroySandbox.mockImplementationOnce(destroy.send);
      const running =
        verb === "destroy"
          ? await startPress(() => actions().destroy(), destroy.started)
          : await startPress(() => actions().verb(verb), request.started);
      expect(chipWord()).toBe(word);
      expect(
        screen.getByRole("region", { name: "Chat status" }).textContent,
      ).toContain(`${word} test-box · pending`);
      expect(taskWord()).toBe(word);
      expect(
        within(screen.getByTestId("live-sandbox-card")).getByText(word),
      ).toBeTruthy();
      expect(screen.getByTestId("sandboxes-header-states").textContent).toBe(
        `1 ${word.toLowerCase()}`,
      );
      expect(screen.getByTestId("chat-composer-mode").textContent).toBe(
        composer,
      );
      const pick = hosts()
        .readHosts()
        .find((host) => host.hostId === HOST);
      expect(pick?.sandbox?.state).toBe(from);
      expect(pick && sandboxDisplayState(pick)).toBe(state);
      expect(currentCards[0]?.state).toBe(from);
      expect(currentTaskRows[0]?.state).toBe(from);
      expect(queryClient.getQueryData(listKey)).toBe(response.response);
      expect(queryClient.getQueryData(registryKey)).toBe(registered);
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

  it("keeps unchanged picker, agent and task rows by identity through unrelated activity", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      queryClient,
      listKey,
      registryKey,
    } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("live");
    const initialHosts = hosts().hosts;
    const initialCards = currentCards;
    const initialTaskRows = currentTaskRows;
    const unrelated = heldRequest<void>();
    const mutation = new MutationObserver(queryClient, {
      mutationFn: unrelated.send,
    });
    const { done } = await startPress(
      () => mutation.mutate(),
      unrelated.started,
    );
    expect(hosts().hosts).toBe(initialHosts);
    expect(currentCards).toBe(initialCards);
    expect(currentTaskRows).toBe(initialTaskRows);
    binding.auth.listSandboxes.mockResolvedValueOnce(listed("awake"));
    fetchRegisteredHosts.mockResolvedValueOnce(registry("awake"));
    await act(async () => {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: listKey, exact: true }),
        queryClient.refetchQueries({ queryKey: registryKey, exact: true }),
      ]);
      unrelated.answer();
      await done;
    });
    expect(hosts().hosts).toBe(initialHosts);
    expect(currentCards).toBe(initialCards);
    expect(currentTaskRows).toBe(initialTaskRows);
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
    await mount("live");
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
    ).toBe("suspended");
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
    expect(taskWord()).toBe("Resuming");
    expect(chipWord()).toBe("Resuming");

    binding.auth.listSandboxes.mockResolvedValue(listed("awake"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: listKey, exact: true }),
    );
    expect(taskWord()).toBe("Awake");
    expect(chipWord()).toBe("Resuming");
    expect(screen.queryByText("Resuming test-box · pending")).toBeNull();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: registryKey, exact: true }),
    );
    expect(chipWord()).toBe("Awake");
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
    "shows the latest server rows while the $name press's refresh is held",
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
      await mount("live");
      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      const { done } = await startPress(
        () => actions().verb("suspend"),
        request.started,
      );
      expect(taskWord()).toBe("Suspending");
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
      expect(taskWord()).toBe("Not running");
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
    await mount("live");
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
    expect(taskWord()).toBe("Stopping");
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
    await mount("live");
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
    expect(taskWord()).toBe("Destroying");
    const list = heldRequest<SandboxListFetchResult>();
    const registered = heldRequest<HostListResponse>();
    binding.auth.listSandboxes.mockImplementationOnce(list.send);
    fetchRegisteredHosts.mockImplementationOnce(registered.send);
    await act(async () => {
      secondDestroy.answer({ kind: "ok", settled: true });
      await done;
      await Promise.all([list.started, registered.started]);
    });
    expect(taskWord()).toBe("Destroying");
    await act(async () => {
      list.answer({ kind: "ok", response: { sandboxes: [first, second] } });
      registered.answer(registry("suspended"));
      await settleReads(listKey, registryKey);
    });
    expect(taskWord()).toBe("Suspended");
  });

  it.each([
    {
      name: "land at the destination",
      listAnswer: listed("suspended"),
      registryAnswer: registry("suspended"),
      word: "Suspended",
    },
    {
      name: "fail",
      listAnswer: { kind: "network-error", detail: "disconnected" },
      registryAnswer: null,
      word: "Awake",
    },
    {
      name: "return the old state",
      listAnswer: listed("awake"),
      registryAnswer: registry("awake"),
      word: "Awake",
    },
  ] as const)(
    "keeps Suspending until both refreshes $name",
    async ({ listAnswer, registryAnswer, word }) => {
      const {
        binding,
        fetchRegisteredHosts,
        mount,
        settleReads,
        listKey,
        registryKey,
      } = setup();
      fetchRegisteredHosts.mockResolvedValue(registry("awake"));
      await mount("live");
      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      const { done } = await startPress(
        () => actions().verb("suspend"),
        request.started,
      );
      const list = heldRequest<SandboxListFetchResult>();
      const registryRead = heldRequest<HostListResponse | null>();
      binding.auth.listSandboxes.mockImplementationOnce(list.send);
      fetchRegisteredHosts.mockImplementationOnce(registryRead.send);
      await act(async () => {
        request.answer({ kind: "ok", settled: true, state: "suspended" });
        await done;
        await Promise.all([list.started, registryRead.started]);
      });
      expect(chipWord()).toBe("Suspending");
      expect(taskWord()).toBe("Suspending");
      expect(screen.queryByText("Suspending test-box · pending")).toBeNull();

      await act(async () => {
        list.answer(listAnswer);
        await settleReads(listKey);
      });
      expect(chipWord()).toBe("Suspending");
      await act(async () => {
        registryRead.answer(registryAnswer);
        await settleReads(listKey, registryKey);
      });
      expect(chipWord()).toBe(word);
    },
  );
});
