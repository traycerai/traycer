import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  onlineManager,
  QueryObserver,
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
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "./sandbox-fixtures";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";

const HOST = "sandbox-host";
const VIEWER = "viewer";
const onSelect = vi.fn<(hostId: string) => void>();
const sources = vi.hoisted<{
  binding: FakeSandboxBinding | null;
  serving: ChatServing | null;
  directory: readonly HostDirectoryEntry[];
  refusalByHostId: ReadonlyMap<string, string>;
  servingListeners: Set<() => void>;
}>(() => ({
  binding: null,
  serving: null,
  servingListeners: new Set(),
  directory: [],
  refusalByHostId: new Map(),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));
vi.mock("@/lib/chats/chat-serving-witness", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useChatServing: () =>
      useSyncExternalStore(
        (listener) => {
          sources.servingListeners.add(listener);
          return () => sources.servingListeners.delete(listener);
        },
        () => sources.serving,
      ),
  };
});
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
    data: sources.directory,
    isError: false,
    isLoading: false,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
vi.mock(
  "@/hooks/host/use-remote-sessions-poll-readiness",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-remote-sessions-poll-readiness")
    >()),
    useRemoteSessionsPollReadiness: () => testSessionReady,
  }),
);
function testSessionReady(hostId: string): boolean {
  return sources.directory.some((entry) => entry.hostId === hostId);
}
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
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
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
      onSelect={onSelect}
      action={null}
      surface="inline"
      intent="pin"
      consequence={null}
      refusalByHostId={sources.refusalByHostId}
      inertExceptHostId={null}
      disabled={false}
      isLoading={options.isLoading}
      listsFailed={options.listsFailed}
      accountHasHost={false}
      onRetryLists={options.retryLists}
      updateViewForHost={null}
      composer={null}
      environmentLabelForHost={null}
      readHostAtDispatch={(hostId) =>
        options.readHosts().find((host) => host.hostId === hostId) ?? null
      }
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

function openHostSearch(): HTMLInputElement {
  fireEvent.click(screen.getByTestId("settings-host-switcher"));
  return screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search hosts",
  });
}

function pickerOption(): HTMLElement {
  return screen.getByTestId(`settings-host-switcher-option-${HOST}`);
}

function enableSandboxChoice(): void {
  const item = sandboxHostListItemFixture(HOST, "awake", false);
  sources.directory = [
    hostListItemToDirectoryEntry(
      { ...item, status: { ...item.status, appVersion: MINIMUM_HOST_VERSION } },
      "wss://relay.example.test",
    ),
  ];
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
      snapshot: () => sources.directory,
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
  const tree = (chat: "live" | "existing" | void) => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runner}>
        <PickerStatus />
        {chat === "existing" ? <ExistingChatStatus /> : <LiveChatStatus />}
        {chat === undefined ? null : <ActionAndTaskProbe />}
      </RunnerHostContext>
    </QueryClientProvider>
  );
  const listKey = sandboxQueryKeys.list(binding.auth, VIEWER);
  const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
  function settleReads(
    ...keys: readonly (readonly unknown[])[]
  ): Promise<void> {
    return new Promise((resolve) => {
      const settle = (): void => {
        if (
          keys.some(
            (queryKey) =>
              queryClient.getQueryState(queryKey)?.fetchStatus === "fetching",
          )
        )
          return;
        unsubscribe();
        resolve();
      };
      const unsubscribe = queryClient.getQueryCache().subscribe(settle);
      settle();
    });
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
    runner,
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
  sources.directory = [];
  sources.refusalByHostId = NO_HOST_OPTION_REFUSALS;
  onSelect.mockClear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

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

describe("a sandbox press in rendered labels", () => {
  it("still finds the server's Awake row when searching during Suspend", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      settleReads,
      listKey,
      registryKey,
    } = setup();
    enableSandboxChoice();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("live");
    const request = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      request.started,
    );
    const search = openHostSearch();
    fireEvent.change(search, { target: { value: "awake" } });
    expect(
      pickerOption().querySelector('[data-slot="host-choice-description"]')
        ?.textContent,
    ).toContain("Suspending");

    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await settleReads(listKey, registryKey);
    });
  });

  it.each(["keyboard", "pointer"] as const)(
    "preserves the highlighted row and its %s gesture when a press is refused",
    async (gesture) => {
      const {
        binding,
        fetchRegisteredHosts,
        mount,
        settleReads,
        listKey,
        registryKey,
      } = setup();
      enableSandboxChoice();
      fetchRegisteredHosts.mockResolvedValue(registry("awake"));
      await mount("live");
      const search = openHostSearch();
      const row = pickerOption();
      fireEvent.keyDown(search, { key: "ArrowDown" });
      expect(search.getAttribute("aria-activedescendant")).toBe(row.id);
      if (gesture === "pointer") fireEvent.pointerDown(row);

      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      const { done } = await startPress(
        () => actions().verb("suspend"),
        request.started,
      );
      expect(search.getAttribute("aria-activedescendant")).toBe(row.id);
      const rejected = expect(done).rejects.toThrow();
      await act(async () => {
        request.answer(refusal(409, "sandbox_busy"));
        await rejected;
        await settleReads(listKey, registryKey);
      });
      expect(search.getAttribute("aria-activedescendant")).toBe(row.id);
      if (gesture === "pointer") fireEvent.click(pickerOption(), { detail: 1 });
      else fireEvent.keyDown(search, { key: "Enter" });
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(HOST);
    },
  );

  it("leaves an empty compact cue empty while showing Stopping in the row description", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      settleReads,
      listKey,
      registryKey,
    } = setup();
    enableSandboxChoice();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("live");
    openHostSearch();
    expect(pickerOption().getAttribute("aria-disabled")).not.toBe("true");
    expect(
      pickerOption().querySelector('[data-slot="host-choice-cue"]'),
    ).toBeNull();
    const request = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
    const { done } = await startPress(
      () => actions().verb("stop"),
      request.started,
    );
    expect(
      pickerOption().querySelector('[data-slot="host-choice-cue"]'),
    ).toBeNull();
    expect(
      pickerOption().querySelector('[data-slot="host-choice-description"]')
        ?.textContent,
    ).toContain("Stopping");
    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "stopped" });
      await done;
      await settleReads(listKey, registryKey);
    });
  });

  it("shows the same press status in the row description and details when the picker refuses the row", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      settleReads,
      listKey,
      registryKey,
    } = setup();
    enableSandboxChoice();
    sources.refusalByHostId = new Map([[HOST, "Host cannot run this chat"]]);
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("live");
    const request = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      request.started,
    );
    openHostSearch();
    const row = pickerOption();
    expect(row.getAttribute("aria-disabled")).toBe("true");
    const description = row.querySelector(
      '[data-slot="host-choice-description"]',
    );
    expect(description?.textContent).toContain("Suspending");
    expect(description?.textContent).toContain("Host cannot run this chat");
    fireEvent.click(
      screen.getByRole("button", { name: "Details for test-box" }),
    );
    const card = screen.getByRole("dialog", { name: "Details for test-box" });
    expect(
      within(card).getByText("Status").nextElementSibling?.textContent,
    ).toBe("Suspending");

    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await settleReads(listKey, registryKey);
    });
  });

  it("keeps the selected chip Destroying after the sandbox list drops the row", async () => {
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
    const destroy = heldRequest<SandboxVerbFetchResult>();
    binding.auth.destroySandbox.mockImplementationOnce(destroy.send);
    const { done } = await startPress(
      () => actions().destroy(),
      destroy.started,
    );
    const list = heldRequest<SandboxListFetchResult>();
    const registered = heldRequest<HostListResponse>();
    binding.auth.listSandboxes.mockImplementationOnce(list.send);
    fetchRegisteredHosts.mockImplementationOnce(registered.send);
    await act(async () => {
      destroy.answer({ kind: "ok", settled: true });
      await done;
      await Promise.all([list.started, registered.started]);
      list.answer({ kind: "ok", response: { sandboxes: [] } });
      await settleReads(listKey);
    });
    const retained = hosts().hosts.find((host) => host.hostId === HOST);
    expect(retained?.sandbox?.summary).toBeNull();
    expect(chipWord()).toBe("Destroying");
    await act(async () => {
      registered.answer(registry("awake"));
      await settleReads(registryKey);
    });
    expect(chipWord()).toBe("Awake");
  });

  it("clears Suspending as soon as the verb replies that the sandbox is gone", async () => {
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
    expect(chipWord()).toBe("Suspending");
    const list = heldRequest<SandboxListFetchResult>();
    const registered = heldRequest<HostListResponse>();
    binding.auth.listSandboxes.mockImplementationOnce(list.send);
    fetchRegisteredHosts.mockImplementationOnce(registered.send);
    await act(async () => {
      request.answer(refusal(404, "sandbox_not_found"));
      expect(await done).toEqual({ kind: "gone" });
      await Promise.all([list.started, registered.started]);
    });
    expect(chipWord()).toBe("Awake");
    await act(async () => {
      list.answer({ kind: "ok", response: { sandboxes: [] } });
      registered.answer({ hosts: [] });
      await settleReads(listKey, registryKey);
    });
  });

  it.each(["answered", "cancelled", "removed", "unobserved"] as const)(
    "holds the label through a replaced list refresh until the replacement is %s",
    async (ending) => {
      const {
        binding,
        fetchRegisteredHosts,
        mount,
        queryClient,
        settleReads,
        listKey,
        registryKey,
        tree,
      } = setup();
      fetchRegisteredHosts.mockResolvedValue(registry("awake"));
      const view = await mount("live");
      const automationKey = sandboxQueryKeys.automation(
        binding.auth,
        VIEWER,
        null,
      );
      const automation = heldRequest<string>();
      queryClient.setQueryData(automationKey, "automation");
      const observer = new QueryObserver(queryClient, {
        queryKey: automationKey,
        queryFn: automation.send,
      });
      const unsubscribe = observer.subscribe(() => undefined);
      const request = heldRequest<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
      const { done } = await startPress(
        () => actions().verb("suspend"),
        request.started,
      );
      const list = heldRequest<SandboxListFetchResult>();
      const registered = heldRequest<HostListResponse>();
      binding.auth.listSandboxes.mockImplementationOnce(list.send);
      fetchRegisteredHosts.mockImplementationOnce(registered.send);
      await act(async () => {
        request.answer({ kind: "ok", settled: true, state: "suspended" });
        await done;
        await Promise.all([
          list.started,
          registered.started,
          automation.started,
        ]);
        registered.answer(registry("awake"));
        await settleReads(registryKey);
      });
      expect(chipWord()).toBe("Suspending");
      const replacement = heldRequest<SandboxListFetchResult>();
      binding.auth.listSandboxes.mockImplementationOnce(replacement.send);
      const replacementDone = Promise.withResolvers<void>();
      await act(async () => {
        void queryClient
          .refetchQueries({ queryKey: listKey, exact: true })
          .then(replacementDone.resolve, replacementDone.reject);
        await replacement.started;
      });
      expect(chipWord()).toBe("Suspending");
      await act(async () => {
        if (ending === "answered") {
          replacement.answer(listed("awake"));
          await replacementDone.promise;
        } else if (ending === "cancelled") {
          await queryClient.cancelQueries({ queryKey: listKey, exact: true });
        } else if (ending === "removed") {
          queryClient.removeQueries({ queryKey: listKey, exact: true });
        } else {
          view.unmount();
          expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe(
            "fetching",
          );
          render(tree("live"));
        }
      });
      // A cancelled replacement is no answer: the pre-press row is still cached.
      expect(chipWord()).toBe(ending === "cancelled" ? "Suspending" : "Awake");
      if (ending === "cancelled") {
        act(() => {
          queryClient.removeQueries({ queryKey: listKey, exact: true });
        });
        expect(chipWord()).toBe("Awake");
      }
      await act(async () => {
        automation.answer("automation");
        list.answer(listed("awake"));
        replacement.answer(listed("awake"));
        await replacementDone.promise;
        await settleReads(automationKey);
        unsubscribe();
      });
    },
  );

  it("holds Suspending through the lifecycle refresh that cancels and re-reads both lists", async () => {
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
    const settleList = heldRequest<SandboxListFetchResult>();
    const settleRegistry = heldRequest<HostListResponse>();
    const edgeList = heldRequest<SandboxListFetchResult>();
    const edgeRegistry = heldRequest<HostListResponse>();
    binding.auth.listSandboxes
      .mockImplementationOnce(settleList.send)
      .mockImplementationOnce(edgeList.send);
    fetchRegisteredHosts
      .mockImplementationOnce(settleRegistry.send)
      .mockImplementationOnce(edgeRegistry.send);
    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await Promise.all([settleList.started, settleRegistry.started]);
    });
    expect(chipWord()).toBe("Suspending");
    sources.serving = {
      ownerHostId: HOST,
      state: "live",
      catchingUp: "transfer",
    };
    await act(async () => {
      for (const listener of sources.servingListeners) listener();
      await Promise.all([edgeList.started, edgeRegistry.started]);
    });
    expect(binding.auth.listSandboxes.mock.calls.length).toBeGreaterThanOrEqual(
      3,
    );
    expect(chipWord()).toBe("Suspending");
    expect(taskWord()).toBe("Suspending");
    await act(async () => {
      edgeList.answer(listed("suspended"));
      edgeRegistry.answer(registry("suspended"));
      await settleReads(listKey, registryKey);
    });
    expect(chipWord()).toBe("Suspended");
  });

  it("holds Suspending while a read waits for the network and ends when it lands", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      queryClient,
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
    onlineManager.setOnline(false);
    try {
      await act(async () => {
        request.answer({ kind: "ok", settled: true, state: "suspended" });
        await done;
      });
      expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe("paused");
      expect(chipWord()).toBe("Suspending");
      binding.auth.listSandboxes.mockResolvedValue(listed("suspended"));
      fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    } finally {
      await act(async () => {
        onlineManager.setOnline(true);
        await settleReads(listKey, registryKey);
      });
    }
    expect(chipWord()).toBe("Suspended");
  });

  it("holds Suspending when a registry family invalidation replaces both settle reads", async () => {
    const { binding, fetchRegisteredHosts, mount, queryClient } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await mount("live");
    const request = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(request.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      request.started,
    );
    const oldList = heldRequest<SandboxListFetchResult>();
    const oldRegistry = heldRequest<HostListResponse>();
    const list = heldRequest<SandboxListFetchResult>();
    const registered = heldRequest<HostListResponse>();
    binding.auth.listSandboxes
      .mockImplementationOnce(oldList.send)
      .mockImplementationOnce(list.send);
    fetchRegisteredHosts
      .mockImplementationOnce(oldRegistry.send)
      .mockImplementationOnce(registered.send);
    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await Promise.all([oldList.started, oldRegistry.started]);
    });
    const refreshed = Promise.withResolvers<void>();
    await act(async () => {
      void queryClient
        .invalidateQueries({ queryKey: authQueryKeys.registeredHostsAll() })
        .then(refreshed.resolve, refreshed.reject);
      await Promise.all([list.started, registered.started]);
    });
    expect(chipWord()).toBe("Suspending");
    expect(taskWord()).toBe("Suspending");
    await act(async () => {
      oldList.answer(listed("awake"));
      oldRegistry.answer(registry("awake"));
      list.answer(listed("suspended"));
      registered.answer(registry("suspended"));
      await refreshed.promise;
    });
    expect(chipWord()).toBe("Suspended");
  });

  it("discards the press on sign-out even if the viewer signs back in before the write settles", async () => {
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
    expect(chipWord()).toBe("Suspending");
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: VIEWER, username: "Viewer" },
      });
    });
    expect(chipWord()).toBe("Awake");
    await act(async () => {
      request.answer({ kind: "ok", settled: true, state: "suspended" });
      await done.catch(() => undefined);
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

  it("renders like the list reader on an ordinary list update and ignores a press outside the task", async () => {
    const { binding, queryClient, runner, listKey, settleReads } = setup();
    const first = testRow("awake");
    const other = { ...first, id: "other", hostId: "other-host" };
    queryClient.setQueryData<SandboxListResponse>(listKey, {
      sandboxes: [first, other],
    });
    const taskRendered = vi.fn<() => void>();
    const listRendered = vi.fn<() => void>();
    function TaskProbe(): ReactNode {
      const task = useTaskSandboxRows("epic");
      taskRendered();
      return (
        <output data-testid="task-render-probe">
          {task.taskRows[0]?.state}
        </output>
      );
    }
    function ListProbe(): ReactNode {
      const list = useSandboxList();
      listRendered();
      return (
        <output>
          {list.data?.sandboxes[0]?.state}
          {String(list.isFetching)}
          {String(list.isError)}
        </output>
      );
    }
    function Wrapper(props: { readonly children: ReactNode }): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <RunnerHostContext value={runner}>{props.children}</RunnerHostContext>
        </QueryClientProvider>
      );
    }
    render(
      <Wrapper>
        <TaskProbe />
        <ListProbe />
      </Wrapper>,
    );
    const updated = heldRequest<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementationOnce(updated.send);
    const refresh = Promise.withResolvers<void>();
    await act(async () => {
      void queryClient
        .refetchQueries({ queryKey: listKey, exact: true })
        .then(refresh.resolve, refresh.reject);
      await updated.started;
    });
    taskRendered.mockClear();
    listRendered.mockClear();
    await act(async () => {
      updated.answer({
        kind: "ok",
        response: { sandboxes: [{ ...first, state: "suspended" }, other] },
      });
      await refresh.promise;
    });
    expect(screen.getByTestId("task-render-probe").textContent).toBe(
      "suspended",
    );
    expect(listRendered).toHaveBeenCalledTimes(1);
    expect(taskRendered).toHaveBeenCalledTimes(listRendered.mock.calls.length);
    const press = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(press.send);
    const otherAction = renderHook(() => useSandboxVerb(other), {
      wrapper: Wrapper,
    });
    taskRendered.mockClear();
    const { done } = await startPress(
      () => otherAction.result.current.mutateAsync("suspend"),
      press.started,
    );
    expect(taskRendered).not.toHaveBeenCalled();

    await act(async () => {
      press.answer({ kind: "ok", settled: true, state: "suspended" });
      await done;
      await settleReads(listKey);
    });
  });

  it("shows Resuming until each surface reads Awake, even with an offline registry", async () => {
    const {
      binding,
      fetchRegisteredHosts,
      mount,
      queryClient,
      listKey,
      registryKey,
      settleReads,
    } = setup();
    binding.auth.listSandboxes.mockResolvedValue(listed("suspended"));
    fetchRegisteredHosts.mockResolvedValue(registry("suspended"));
    await mount("live");
    const wake = heldRequest<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementationOnce(wake.send);
    const { done } = await startPress(
      () => actions().verb("resume"),
      wake.started,
    );
    expect(taskWord()).toBe("Resuming");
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
    binding.auth.listSandboxes.mockResolvedValue(listed("awake"));
    await act(() =>
      queryClient.refetchQueries({ queryKey: listKey, exact: true }),
    );
    expect(taskWord()).toBe("Awake");
    expect(chipWord()).toBe("Resuming");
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
  });

  it("shows the latest server rows while the refused press's refresh is held", async () => {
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
      request.answer(refusal(409, "sandbox_busy"));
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

  it("keeps both batch cards destroying until the refresh lands", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: /Sandboxes/ }));
    const secondCard = (): HTMLElement => {
      const card = screen
        .getAllByTestId("live-sandbox-card")
        .find((row) => within(row).queryByText("second") !== null);
      if (card === undefined) throw new Error("Second sandbox card is missing");
      return card;
    };
    expect(within(secondCard()).getByText("Suspended")).toBeTruthy();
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
    expect(within(secondCard()).getByText("Destroying")).toBeTruthy();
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
    expect(within(secondCard()).getByText("Destroying")).toBeTruthy();
    await act(async () => {
      list.answer({ kind: "ok", response: { sandboxes: [first, second] } });
      registered.answer(registry("suspended"));
      await settleReads(listKey, registryKey);
    });
    expect(taskWord()).toBe("Suspended");
    expect(within(secondCard()).getByText("Suspended")).toBeTruthy();
  });

  it.each([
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
