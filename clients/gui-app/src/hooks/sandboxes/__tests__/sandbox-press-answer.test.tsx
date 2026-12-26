import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import {
  defaultScheduler,
  notifyManager,
  queryOptions,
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
} from "@traycer-clients/shared/host-client/sandbox-control";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const HOST = "sandbox-host";
const VIEWER = "viewer";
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
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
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
  type SandboxBatchResult,
  type SandboxDestroyBatchRequest,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import {
  recordSandboxRowAnswer,
  sandboxListReadSentAt,
  sandboxListReadSequence,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxPresences } from "@/hooks/sandboxes/use-sandbox-presence";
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
  const live = useLiveChatSandboxState({
    epicId: "epic",
    chatId: "chat",
    hostId: HOST,
    ownerReachable: true,
    hostCopy: "none",
    arrival: null,
  });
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
    startAsked: false,
  });
  return (
    <section aria-label="Chat status">
      <ChatSandboxFooter line={view.line} typingStarts changeHost={null} />
      {view.line?.place === "slot" ? <p>{view.line.text}</p> : null}
      <output data-testid="chat-composer-mode">{view.composer.kind}</output>
    </section>
  );
}

function PickerStatus(): ReactNode {
  const options = useHostOptions();
  return (
    <HostSwitcher
      hosts={options.hosts}
      selected={options.hosts.find((host) => host.hostId === HOST) ?? null}
      onSelect={() => undefined}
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

let sandboxActions: {
  readonly verb: (verb: SandboxLifecycleVerb) => Promise<SandboxVerbOutcome>;
  readonly destroy: () => Promise<boolean>;
  readonly batch: (
    request: SandboxDestroyBatchRequest,
  ) => Promise<readonly SandboxBatchResult[]>;
} | null = null;
let currentCards: readonly SandboxSummary[] = [];

function actions() {
  if (sandboxActions === null)
    throw new Error("Sandbox actions have not mounted");
  return sandboxActions;
}

function renderAgentSandboxRow(summary: SandboxSummary): ReactNode {
  return (
    <LiveSandboxStatusRow
      summary={summary}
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
    currentCards = cards;
  }, [cards]);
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
  currentCards = [];
  sources.binding = null;
  sources.serving = null;
  sources.directory = [];
  sources.refusalByHostId = NO_HOST_OPTION_REFUSALS;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

function answered(
  state: HostSandboxState,
  settled: boolean,
): Extract<SandboxLifecycleVerbFetchResult, { kind: "ok" }> {
  return { kind: "ok", settled, state, sandbox: testRow(state) };
}

/** The reads the press's own settle starts, held so no read can answer for it. */
function holdSettleReads(harness: {
  readonly binding: FakeSandboxBinding;
  readonly fetchRegisteredHosts: {
    mockImplementationOnce: (read: () => Promise<HostListResponse>) => unknown;
  };
}) {
  const list = heldRequest<SandboxListFetchResult>();
  const registered = heldRequest<HostListResponse>();
  harness.binding.auth.listSandboxes.mockImplementationOnce(list.send);
  harness.fetchRegisteredHosts.mockImplementationOnce(registered.send);
  return { list, registered };
}

describe("a sandbox press the server answers with its row", () => {
  it("shows a verb row written during list failure without making it fresh evidence", async () => {
    const harness = setup();
    harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await harness.mount("live");
    const before = harness.queryClient.getQueryData<SandboxListResponse>(
      harness.listKey,
    );
    if (before === undefined)
      throw new Error(
        "expected a successful list answer before refetch failure",
      );

    const presence = renderHook(
      () =>
        useSandboxPresences([
          { sandboxId: testRow("awake").id, hostId: HOST },
        ])[0],
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={harness.queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    expect(presence.result.current.kind).toBe("present");
    harness.binding.auth.listSandboxes.mockRejectedValueOnce(
      new Error("list read failed"),
    );
    await act(async () => {
      await harness.queryClient.refetchQueries({
        queryKey: harness.listKey,
        exact: true,
      });
    });
    expect(harness.queryClient.getQueryState(harness.listKey)?.status).toBe(
      "error",
    );
    expect(presence.result.current).toMatchObject({
      kind: "stale",
      summary: { state: "awake" },
    });
    const held = holdSettleReads(harness);
    harness.binding.auth.runSandboxVerb.mockResolvedValueOnce(
      answered("suspending", false),
    );
    const { done } = await startPress(
      () => actions().verb("suspend"),
      Promise.resolve(),
    );
    await act(async () => {
      await done;
      await Promise.all([held.list.started, held.registered.started]);
    });

    const after = harness.queryClient.getQueryData<SandboxListResponse>(
      harness.listKey,
    );
    expect(harness.queryClient.getQueryState(harness.listKey)?.status).toBe(
      "error",
    );
    if (after === undefined) throw new Error("missing verb answer");
    expect(presence.result.current).toMatchObject({
      kind: "stale",
      summary: { state: "suspending" },
    });
    // The picker still trusts the registry and usage hides a failed list.
    expect(chipWord()).toBe("Awake");
    expect(taskWord()).toBeNull();
    expect(
      screen.getByRole("region", { name: "Chat status" }).textContent,
    ).toContain("Suspending test-box");
    expect(sandboxListReadSentAt(after)).toBe(sandboxListReadSentAt(before));
    expect(sandboxListReadSequence(after)).toBe(
      sandboxListReadSequence(before),
    );

    await act(async () => {
      held.list.answer(listed("suspending"));
      held.registered.answer(registry("awake"));
      await harness.settleReads(harness.listKey, harness.registryKey);
    });
    expect(chipWord()).toBe("Suspending");
    expect(taskWord()).toBe("Suspending");
    expect(presence.result.current.kind).toBe("present");
    const recovered = harness.queryClient.getQueryData<SandboxListResponse>(
      harness.listKey,
    );
    if (recovered === undefined) throw new Error("missing recovery");
    expect(sandboxListReadSequence(recovered)).toBeGreaterThan(
      sandboxListReadSequence(before) ?? 0,
    );
  });

  it("shows the answered state on the picker, the chat card and the task row with no further read", async () => {
    const harness = setup();
    harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await harness.mount("live");
    const held = holdSettleReads(harness);
    harness.binding.auth.runSandboxVerb.mockResolvedValueOnce(
      answered("suspending", false),
    );
    const { done } = await startPress(
      () => actions().verb("suspend"),
      Promise.resolve(),
    );
    await act(async () => {
      await done;
      await Promise.all([held.list.started, held.registered.started]);
    });
    expect(harness.binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
      testRow("awake").id,
      "suspend",
      { gesture: null, answerOnceRecorded: true },
      expect.any(Number),
    );
    // Neither re-read has answered: this is the 202 body's row alone, and the
    // registry cached from before the press still reads awake.
    expect(
      harness.queryClient.getQueryData<HostListResponse>(harness.registryKey)
        ?.hosts[0].sandboxState,
    ).toBe("awake");
    expect(chipWord()).toBe("Suspending");
    expect(taskWord()).toBe("Suspending");
    expect(currentCards[0]?.state).toBe("suspending");
    expect(
      harness.queryClient.getQueryData<SandboxListResponse>(harness.listKey)
        ?.sandboxes[0],
    ).toMatchObject({ state: "suspending" });
    await act(async () => {
      held.list.answer(listed("suspending"));
      held.registered.answer(registry("awake"));
      await harness.settleReads(harness.listKey, harness.registryKey);
    });
    expect(chipWord()).toBe("Suspending");
    expect(taskWord()).toBe("Suspending");
  });

  it("writes the row an older server's long 200 answers at rest", async () => {
    const harness = setup();
    harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await harness.mount("live");
    const held = holdSettleReads(harness);
    harness.binding.auth.runSandboxVerb.mockResolvedValueOnce(
      answered("suspended", true),
    );
    const { done } = await startPress(
      () => actions().verb("suspend"),
      Promise.resolve(),
    );
    await act(async () => {
      await done;
      await Promise.all([held.list.started, held.registered.started]);
    });
    expect(chipWord()).toBe("Suspended");
    expect(taskWord()).toBe("Suspended");
    expect(currentCards[0]?.state).toBe("suspended");
    await act(async () => {
      held.list.answer(listed("suspended"));
      held.registered.answer(registry("awake"));
      await harness.settleReads(harness.listKey, harness.registryKey);
    });
  });

  it("writes nothing when the server refuses", async () => {
    const harness = setup();
    harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await harness.mount("live");
    const before = harness.queryClient.getQueryData(harness.listKey);
    const held = holdSettleReads(harness);
    harness.binding.auth.runSandboxVerb.mockResolvedValueOnce(
      refusal(409, "sandbox_busy"),
    );
    const { done } = await startPress(
      () => actions().verb("suspend"),
      Promise.resolve(),
    );
    await act(async () => {
      await done.catch(() => undefined);
      await Promise.all([held.list.started, held.registered.started]);
    });
    expect(harness.queryClient.getQueryData(harness.listKey)).toBe(before);
    expect(chipWord()).toBe("Awake");
    expect(taskWord()).toBe("Awake");
    expect(currentCards[0]?.state).toBe("awake");
    await act(async () => {
      held.list.answer(listed("awake"));
      held.registered.answer(registry("awake"));
      await harness.settleReads(harness.listKey, harness.registryKey);
    });
  });

  it("writes nothing into another account's list when the account changed during the press", async () => {
    const harness = setup();
    harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await harness.mount("live");
    const answer = heldRequest<SandboxLifecycleVerbFetchResult>();
    harness.binding.auth.runSandboxVerb.mockImplementationOnce(answer.send);
    const { done } = await startPress(
      () => actions().verb("suspend"),
      answer.started,
    );
    const otherKey = sandboxQueryKeys.list(harness.binding.auth, "other");
    harness.queryClient.setQueryData(otherKey, listed("awake").response);
    const before = harness.queryClient.getQueryData(otherKey);
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "other", username: "Other" },
      });
    });
    await act(async () => {
      answer.answer(answered("suspending", false));
      await done.catch(() => undefined);
    });
    expect(harness.queryClient.getQueryData(otherKey)).toBe(before);
  });
});

describe("a destroy the server answers with its row", () => {
  it.each(["card", "batch"] as const)(
    "sends the once-recorded request and shows the destroying row at once, from the %s",
    async (mode) => {
      const harness = setup();
      const resting = mode === "batch" ? "suspended" : "awake";
      harness.binding.auth.listSandboxes.mockResolvedValue(listed(resting));
      harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
      await harness.mount("live");
      // The batch re-reads the list once before it destroys; the settle reads
      // queue behind that one.
      if (mode === "batch") {
        harness.binding.auth.listSandboxes.mockResolvedValueOnce(
          listed(resting),
        );
      }
      const held = holdSettleReads(harness);
      harness.binding.auth.destroySandbox.mockResolvedValueOnce({
        kind: "ok",
        settled: false,
        sandbox: testRow("destroying"),
      });
      const row = testRow(resting);
      const { done } = await startPress(async () => {
        if (mode === "card") await actions().destroy();
        else
          await actions().batch({
            startedBy: VIEWER,
            targets: [
              {
                sandboxId: row.id,
                hostId: row.hostId,
                name: row.displayName,
                guard: "idle",
              },
            ],
          });
      }, Promise.resolve());
      await act(async () => {
        await done;
        await Promise.all([held.list.started, held.registered.started]);
      });
      expect(
        harness.binding.auth.destroySandbox,
      ).toHaveBeenCalledExactlyOnceWith(row.id, mode === "batch", true);
      expect(currentCards[0]?.state).toBe("destroying");
      expect(taskWord()).toBe("Destroying");
      expect(chipWord()).toBe("Destroying");
    },
  );

  it("shows the destroyed row at once on a destroyed answer, never the old state, and stops offering it in the picker", async () => {
    const harness = setup();
    sources.directory = [sandboxHostEntry(HOST, null)];
    harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await harness.mount("live");
    const held = holdSettleReads(harness);
    harness.binding.auth.destroySandbox.mockResolvedValueOnce({
      kind: "ok",
      settled: true,
      sandbox: testRow("destroyed"),
    });
    const { done } = await startPress(
      () => actions().destroy(),
      Promise.resolve(),
    );
    await act(async () => {
      await done;
      await Promise.all([held.list.started, held.registered.started]);
    });
    // The list read that follows does not hold the row; until it answers the
    // server's own `destroyed` stands, the registry's awake does not, and the
    // picker stops offering the destroyed host even while the directory entry
    // is still dialable.
    expect(
      harness.queryClient
        .getQueryData<SandboxListResponse>(harness.listKey)
        ?.sandboxes.map((row) => row.state),
    ).toEqual(["destroyed"]);
    expect(chipWord()).toBe("Destroyed");
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    expect(
      await screen.findByText(
        "Selected host unavailable. Choose another destination.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByTestId(`settings-host-switcher-option-${HOST}`),
    ).toBeNull();
  });

  it.each(["verb", "card", "batch"] as const)(
    "cancels a pre-answer list read so its late response does not overwrite the %s answer",
    async (mode) => {
      const harness = setup();
      const resting = mode === "batch" ? "suspended" : "awake";
      const nextState = mode === "verb" ? "suspending" : "destroying";
      const nextWord = mode === "verb" ? "Suspending" : "Destroying";
      harness.binding.auth.listSandboxes.mockResolvedValue(listed(resting));
      harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
      await harness.mount("live");

      // A list read begins before the press answers and stays in flight until
      // after the press writes its row.
      const staleRead = heldRequest<SandboxListFetchResult>();
      harness.binding.auth.listSandboxes.mockImplementationOnce(staleRead.send);
      void harness.queryClient.refetchQueries({
        queryKey: harness.listKey,
        exact: true,
      });
      await staleRead.started;

      if (mode === "batch") {
        // The batch re-reads the list directly before it destroys; the settle
        // read queues behind that one.
        harness.binding.auth.listSandboxes.mockResolvedValueOnce(
          listed(resting),
        );
      }
      const held = holdSettleReads(harness);
      if (mode === "verb") {
        harness.binding.auth.runSandboxVerb.mockResolvedValueOnce(
          answered(nextState, false),
        );
      } else {
        harness.binding.auth.destroySandbox.mockResolvedValueOnce({
          kind: "ok",
          settled: false,
          sandbox: testRow(nextState),
        });
      }
      const row = testRow(resting);
      const { done } = await startPress(async () => {
        if (mode === "verb") await actions().verb("suspend");
        else if (mode === "card") await actions().destroy();
        else
          await actions().batch({
            startedBy: VIEWER,
            targets: [
              {
                sandboxId: row.id,
                hostId: row.hostId,
                name: row.displayName,
                guard: "idle",
              },
            ],
          });
      }, Promise.resolve());
      await act(async () => {
        await done;
        await Promise.all([held.list.started, held.registered.started]);
      });

      // The older list read now resolves with the pre-press state. Because it
      // was cancelled before the write, it must not replace the answered row.
      await act(async () => {
        staleRead.answer(listed(resting));
        await Promise.resolve();
      });
      expect(
        harness.queryClient.getQueryData<SandboxListResponse>(harness.listKey)
          ?.sandboxes[0],
      ).toMatchObject({ state: nextState });
      expect(chipWord()).toBe(nextWord);
      expect(taskWord()).toBe(nextWord);
      expect(currentCards[0]?.state).toBe(nextState);

      await act(async () => {
        held.list.answer(listed(nextState));
        held.registered.answer(registry("awake"));
        await harness.settleReads(harness.listKey, harness.registryKey);
      });
      expect(chipWord()).toBe(nextWord);
    },
  );
});

describe("the host picker", () => {
  it("offers a refresh button when it opens", async () => {
    const harness = setup();
    harness.fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    await harness.mount("live");
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    expect(
      await screen.findByRole("button", { name: "Refresh hosts" }),
    ).toBeTruthy();
  });
});

describe("recordSandboxRowAnswer", () => {
  const key = ["answer-test"] as const;
  const stillSignedIn = () => true;

  it("replaces one row and keeps the list's read stamp", async () => {
    const client = new QueryClient();
    const first = testRow("awake");
    const other = sandboxSummaryFixture({ id: "other", hostId: "other-host" });
    client.setQueryData<SandboxListResponse>(key, {
      sandboxes: [first, other],
    });
    const next = { ...first, state: "suspending" as const };
    await recordSandboxRowAnswer(client, key, next, stillSignedIn);
    expect(client.getQueryData<SandboxListResponse>(key)?.sandboxes).toEqual([
      next,
      other,
    ]);
  });

  it("keeps a destroyed answer's row until the next list read, and the surfaces that count rows skip it", async () => {
    const client = new QueryClient();
    const first = testRow("awake");
    client.setQueryData<SandboxListResponse>(key, { sandboxes: [first] });
    await recordSandboxRowAnswer(
      client,
      key,
      { ...first, state: "destroyed" },
      stillSignedIn,
    );
    const list = client.getQueryData<SandboxListResponse>(key);
    expect(list?.sandboxes.map((row) => row.state)).toEqual(["destroyed"]);
    expect(list === undefined ? null : listedSandboxRows(list)).toEqual([]);
  });

  it("leaves the list's read status as it was, so a failed read still outranks the rows it kept", async () => {
    const client = new QueryClient();
    const first = testRow("awake");
    const second = { ...first, id: "sbx_2", hostId: "other-host" };
    client.setQueryData<SandboxListResponse>(
      key,
      { sandboxes: [first, second] },
      { updatedAt: Date.now() - 60_000 },
    );
    await client
      .fetchQuery(
        queryOptions({
          queryKey: key,
          queryFn: (): Promise<SandboxListResponse> =>
            Promise.reject(new Error("list read failed")),
          retry: false,
          staleTime: 0,
        }),
      )
      .catch(() => undefined);
    const before = client.getQueryState(key);
    expect(before?.errorUpdatedAt).toBeGreaterThan(before?.dataUpdatedAt ?? 0);

    await recordSandboxRowAnswer(
      client,
      key,
      {
        ...first,
        state: "suspending",
      },
      stillSignedIn,
    );

    const after = client.getQueryState(key);
    expect(after?.dataUpdatedAt).toBe(before?.dataUpdatedAt);
    expect(after?.errorUpdatedAt).toBe(before?.errorUpdatedAt);
    expect(
      client
        .getQueryData<SandboxListResponse>(key)
        ?.sandboxes.map((row) => row.state),
    ).toEqual(["suspending", "awake"]);
  });

  it("writes nothing if the account changes while cancelling in-flight reads", async () => {
    const client = new QueryClient();
    const first = testRow("awake");
    const before: SandboxListResponse = { sandboxes: [first] };
    client.setQueryData<SandboxListResponse>(key, before);
    let currentAccount = true;
    const cancelGate = Promise.withResolvers<void>();
    const cancelStarted = Promise.withResolvers<void>();
    vi.spyOn(client, "cancelQueries").mockImplementationOnce(() => {
      cancelStarted.resolve();
      return cancelGate.promise;
    });

    const write = recordSandboxRowAnswer(
      client,
      key,
      { ...first, state: "suspending" },
      () => currentAccount,
    );
    await cancelStarted.promise;
    currentAccount = false;
    cancelGate.resolve();
    await write;

    expect(client.getQueryData(key)).toBe(before);
  });

  it("leaves a list that was not read, a row it lacks and a newer cached row alone", async () => {
    const client = new QueryClient();
    const row = testRow("awake");
    await recordSandboxRowAnswer(client, key, row, stillSignedIn);
    expect(client.getQueryData(key)).toBeUndefined();
    const list = { sandboxes: [row] };
    client.setQueryData<SandboxListResponse>(key, list);
    await recordSandboxRowAnswer(
      client,
      key,
      { ...row, id: "absent" },
      stillSignedIn,
    );
    await recordSandboxRowAnswer(
      client,
      key,
      {
        ...row,
        state: "suspending",
        lastTransitionAt: row.lastTransitionAt - 1,
      },
      stillSignedIn,
    );
    expect(client.getQueryData(key)).toBe(list);
  });
});
