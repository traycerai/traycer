import { useState, type ReactElement, type ReactNode } from "react";
import { taskSandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import {
  EpicUsageMenuDialog,
  EpicUsageMenuItem,
  EpicUsageRequestDialog,
} from "@/components/epic-canvas/panels/epic-usage-entry-point";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import {
  clearSandboxUsage,
  openSandboxUsage,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

/**
 * Successor to `epic-shell-cost-badge.test.tsx` (whose regression
 * coverage this replaces): the AMBIENT badge is gone by design, so
 * its "renders a stuck-pending query self-heals via poll" scenario no
 * longer has a subject. What survives is the mount-composition discipline
 * that test existed to prove - a real `<EpicSessionProvider>` tree over a real
 * `HostClient` + `MockHostMessenger`, not a module-mocked substitute - now
 * applied to the numberless entry point and the dialog it opens on demand.
 */

const HOST_ID = mockLocalHostEntry.hostId;
const EPIC_ID = "epic-usage-entry-point-live";
const TAB_ID = "epic-usage-entry-point-live-tab";

type UsageSummaryRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type UsageSummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type WorktreeListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "worktree.listAllForHost"
>;

const ZERO_PROVENANCE_SPLIT: UsageSummaryResponse["summary"]["totals"]["provenanceSplit"] =
  {
    providerReported: { costUsd: 0, factCount: 0, tokenCount: 0 },
    modelPriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
    unpriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
  };

function pricedUsageSummaryResponse(): UsageSummaryResponse {
  return {
    servedBy: "cloud",
    summary: {
      window: {
        timezone: "UTC",
        windowDays: 30,
        startAtInclusive: 0,
        endAtExclusive: 1,
      },
      epicId: EPIC_ID,
      chatId: null,
      totals: {
        factCount: 1,
        tokens: {
          uncachedInputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 50,
        },
        knownCostUsd: 0.113,
        knownCacheSavingsUsd: 0,
        knownReasoningTokens: 0,
        costProvenance: "modelPriced",
        provenanceSplit: ZERO_PROVENANCE_SPLIT,
      },
      buckets: [
        {
          day: "2026-08-09",
          harnessId: "claude",
          model: "claude-sonnet-5",
          factCount: 1,
          tokens: {
            uncachedInputTokens: 100,
            cacheReadInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 50,
          },
          knownCostUsd: 0.113,
          knownCacheSavingsUsd: 0,
          knownReasoningTokens: 0,
          costProvenance: "modelPriced",
        },
      ],
      chatBuckets: [],
      hostBuckets: [],
      distinctEpicCount: 1,
      distinctChatCount: 1,
      outcomeBreakdown: {
        completed: 1,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: { measured: 1, partial: 0, absent: 0 },
      turnRows: null,
      turnRowsTruncated: false,
    },
    coverage: {
      pricedFactCount: 1,
      unpricedFactCount: 0,
      pricedTokenCount: 150,
      unpricedTokenCount: 0,
    },
  };
}

function emptyWorktreeListResponse(): WorktreeListResponse {
  return { worktrees: [], nextCursor: null };
}

const usageSummaryCallCount = { current: 0 };
const sandboxSummaryCallCount = { current: 0 };
/** Every `host.usage.summary` request payload this suite has seen, in order. */
const usageSummaryRequests: UsageSummaryRequest[] = [];

const liveHostClientSpine = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  schedulingPolicy: hostRpcSchedulingPolicy,
  invalidator: { invalidateHostScope: () => undefined },
  findHostById: (hostId) =>
    hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${Math.random().toString(36).slice(2, 8)}`,
    handlers: {
      "host.usage.summary": (request: UsageSummaryRequest) => {
        usageSummaryCallCount.current += 1;
        usageSummaryRequests.push(request);
        return pricedUsageSummaryResponse();
      },
      "host.usage.sandboxSummary": (request) => {
        sandboxSummaryCallCount.current += 1;
        return taskSandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [],
        });
      },
      "worktree.listAllForHost": () => emptyWorktreeListResponse(),
    },
  }),
});
liveHostClientSpine.setRequestContext(
  createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
);
const liveHostClient = liveHostClientSpine.createRequester(mockLocalHostEntry);

const authService = {
  revalidateCurrentContext: vi.fn(() => Promise.resolve({ kind: "valid" })),
};

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => liveHostClient,
    // The SPINE, a separate export.
    useHostRuntimeClient: () => liveHostClient,
    useHostBinding: () => ({ hostClient: liveHostClient }),
    useAuthService: () => authService,
  };
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null || hostId === HOST_ID ? liveHostClient : null,
}));

// The app-wide EFFECTIVE host, kept MOVABLE so one arm below can pull it away
// from the Epic session's host. `EpicUsageEntryPoint` used to read this hook
// and now reads the session's host instead; with both pinned to `HOST_ID` the
// two are indistinguishable, and the suite would go on passing against the
// defect it is meant to hold closed.
const effectiveHostId = vi.hoisted(() => ({ current: "" }));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => effectiveHostId.current,
  useDerivedEffectiveHostId: () => effectiveHostId.current,
}));

// Threw until the stream-factory override was deleted and `EpicSessionProvider`
// started opening its transport unconditionally; the throw was safe only while
// that branch made the opener unreachable. The fake supplies "no socket in
// tests" instead - this suite's real subject is the host RPC round trip, and
// the session's stream is driven at the WORKER seam below.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
    data: undefined,
    variables: undefined,
  }),
}));

/** The jsdom setup file's coreless worker, put back in `afterEach`. */
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

interface ControlledSession {
  readonly lanes: LaneSessionDriver;
  /** How many times a session for the task has opened its lanes. */
  readonly lanesOpened: () => number;
}

/** Installs a worker whose lanes the test serves; a worker per spawn. */
function installControlledFactory(): ControlledSession {
  let lanesOpened = 0;
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  const lanes = createLaneSessionDriver({
    unaries: answeringWorkspaceContext({
      ...emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Live Epic",
        permissionRole: "editor",
      }),
      repos: [
        {
          task: null,
          repoIdentifier: { owner: "traycer", repo: "cached-repo" },
          createdAt: 0,
          createdBy: "u",
        },
      ],
    }),
    onLanesOpened: () => {
      lanesOpened += 1;
    },
  });
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker(lanes.factories).createWorker(),
  );
  return { lanes, lanesOpened: () => lanesOpened };
}

/** Serves the live task once the session has opened both lanes. */
async function serveLiveEpic(controlled: ControlledSession): Promise<void> {
  await waitFor(() => {
    controlled.lanes.statusCallbacks();
    controlled.lanes.stateCallbacks();
  });
  act(() => {
    controlled.lanes.serve(laneTask({ title: "Live Epic" }));
  });
}

/** The menu's Usage item and dialog, beside a mark of whether the task's session is live. */
function EntryPointInSession(): ReactNode {
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  const [usageOpen, setUsageOpen] = useState(false);
  return (
    <>
      <div
        data-testid="session-ready"
        data-ready={sessionReady ? "true" : "false"}
      />
      <DropdownMenu open>
        <DropdownMenuContent>
          <EpicUsageMenuItem
            epicId={EPIC_ID}
            onSelect={() => setUsageOpen(true)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <EpicUsageMenuDialog
        viewTabId="view-tab"
        epicId={EPIC_ID}
        open={usageOpen}
        onOpenChange={setUsageOpen}
      />
    </>
  );
}

function renderEntryPointTree(queryClient: QueryClient): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          <EntryPointInSession />
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderEntryPoint(queryClient: QueryClient) {
  return render(renderEntryPointTree(queryClient));
}

describe("<EpicUsageRequestDialog /> and <EpicUsageMenuItem /> - real host RPC round trip", () => {
  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    usageSummaryCallCount.current = 0;
    sandboxSummaryCallCount.current = 0;
    usageSummaryRequests.length = 0;
    clearSandboxUsage();
    effectiveHostId.current = HOST_ID;
  });

  afterEach(() => {
    cleanup();
    clearSandboxUsage();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    __getOpenEpicRegistryForTests().disposeAll();
    // RESTORED, not nulled - see `previousWorkerFactory`.
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    resetNegotiatedManifests();
  });

  it("opens selected sandbox usage without borrowing the effective host when the session host is unresolved", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    effectiveHostId.current = HOST_ID;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-fixture-1", username: "viewer" },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TestRouterProvider>
          <TooltipProvider>
            <EpicUsageRequestDialog epicId={EPIC_ID} viewTabId="view-tab" />
          </TooltipProvider>
        </TestRouterProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() =>
      openSandboxUsage(EPIC_ID, "sandbox-selected", "Selected sandbox"),
    );
    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(
      await screen.findByRole("heading", { name: "Selected sandbox" }),
    ).toBeDefined();
    expect(useSandboxUsageNavigation.getState().request).toMatchObject({
      epicId: EPIC_ID,
      sandboxId: "sandbox-selected",
    });
    // The sandbox reads are the task's list and the selected sandbox.
    await waitFor(() => {
      for (const { method, reads } of [
        { method: "host.usage.summary", reads: 1 },
        { method: "host.usage.sandboxSummary", reads: 2 },
      ]) {
        const observed = queryClient.getQueryCache().findAll({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, method) &&
            query.getObserversCount() > 0,
        });
        expect(observed.map((query) => query.isActive())).toEqual(
          Array.from({ length: reads }, () => false),
        );
      }
    });
    expect(usageSummaryCallCount.current).toBe(0);
    expect(sandboxSummaryCallCount.current).toBe(0);
    queryClient.clear();
  });

  it("keeps another task's selection when the open dialog closes", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-fixture-1", username: "viewer" },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TestRouterProvider>
          <TooltipProvider>
            <EpicUsageRequestDialog epicId={EPIC_ID} viewTabId="view-tab" />
          </TooltipProvider>
        </TestRouterProvider>
      </QueryClientProvider>,
    );
    act(() => openSandboxUsage(EPIC_ID, "owned-sandbox", "Owned sandbox"));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "All usage" }));
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
    act(() => openSandboxUsage("other-epic", "other-sandbox", "Other sandbox"));
    const foreignRequest = useSandboxUsageNavigation.getState().request;
    expect(foreignRequest).toMatchObject({
      epicId: "other-epic",
      sandboxId: "other-sandbox",
    });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useSandboxUsageNavigation.getState().request).toBe(foreignRequest);
    queryClient.clear();
  });

  it("clears retained sandbox navigation on viewer change so returning to the original viewer cannot reopen it", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-fixture-1", username: "viewer" },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TestRouterProvider>
          <TooltipProvider>
            <EpicUsageRequestDialog epicId={EPIC_ID} viewTabId="view-tab" />
          </TooltipProvider>
        </TestRouterProvider>
      </QueryClientProvider>,
    );
    act(() => openSandboxUsage(EPIC_ID, "sandbox-selected", "Private sandbox"));
    await screen.findByRole("dialog");
    act(() =>
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "viewer-b", username: "viewer-b" },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
    act(() =>
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-fixture-1", username: "viewer" },
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    queryClient.clear();
  });

  it("clears an owned sandbox request on unmount rather than reopening it on remount", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-fixture-1", username: "viewer" },
    });
    const tree = (
      <QueryClientProvider client={queryClient}>
        <TestRouterProvider>
          <TooltipProvider>
            <EpicUsageRequestDialog epicId={EPIC_ID} viewTabId="view-tab" />
          </TooltipProvider>
        </TestRouterProvider>
      </QueryClientProvider>
    );
    const view = render(tree);
    act(() =>
      openSandboxUsage(EPIC_ID, "sandbox-selected", "Selected sandbox"),
    );
    await screen.findByRole("dialog");
    view.unmount();
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
    render(tree);
    expect(screen.queryByRole("dialog")).toBeNull();
    queryClient.clear();
  });

  it("renders the Usage menu item once the session is live and the host has negotiated host.usage.summary - never fetching ambiently", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["host.usage.summary"]);
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0, staleTime: 60_000 },
      },
    });

    renderEntryPoint(queryClient);

    await serveLiveEpic(controlled);

    const entryPoint = await screen.findByTestId("epic-usage-menu-item");
    expect(entryPoint.textContent).toBe("Usage");
    // Give any accidental ambient fetch a tick to fire before asserting it
    // never did - the whole point of the on-demand redesign.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(usageSummaryCallCount.current).toBe(0);
    expect(screen.queryByTestId("epic-usage-dialog")).toBeNull();

    queryClient.clear();
  });

  it("stays on the RETAINED session's host while a re-point to another host establishes", async () => {
    // The reachable divergence, driven rather than asserted: the effective
    // host moves from A to B, `EpicSessionProvider` starts a replacement, and
    // it does NOT complete - the second stream is never given a snapshot here,
    // which is exactly what a slow or failed re-point looks like. Through all
    // of it the A handle stays registered and RENDERED, and only the canvas is
    // made inert (`epic-shell.tsx` passes `readOnly` to the tile subtree
    // alone), so the entry point outside it remains interactive.
    //
    // Note the test could not create this state by starting at B: the session's
    // host is derived FROM the effective host, so the two only diverge once a
    // session already exists. That is why the flip happens after the first
    // snapshot lands.
    //
    // ONLY A advertises the method, which is what makes the assertion decisive
    // rather than decorative: a build reading `useEffectiveHostId()` resolves
    // `host-elsewhere`, whose manifest has no `host.usage.summary`, and the
    // entry point disappears.
    recordNegotiatedHostMethods(HOST_ID, ["host.usage.summary"]);
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0, staleTime: 60_000 },
      },
    });

    const view = renderEntryPoint(queryClient);

    await serveLiveEpic(controlled);

    // Premise: the entry point is up on the session's own host before anything
    // moves. Without this the assertion after the flip proves nothing - an
    // element that was never there cannot survive.
    await screen.findByTestId("epic-usage-menu-item");

    effectiveHostId.current = "host-elsewhere";
    view.rerender(renderEntryPointTree(queryClient));

    // The replacement really was started and really has not settled - a
    // re-point that never began would leave this passing for the wrong reason.
    await waitFor(() => {
      expect(controlled.lanesOpened()).toBeGreaterThan(1);
    });

    expect(screen.queryByTestId("epic-usage-menu-item")).not.toBeNull();

    queryClient.clear();
  });

  it("renders nothing when the host has not negotiated host.usage.summary - unsupported stays silent, not a crash", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0, staleTime: 60_000 },
      },
    });

    renderEntryPoint(queryClient);

    await serveLiveEpic(controlled);

    await waitFor(() => {
      expect(screen.getByTestId("session-ready").dataset.ready).toBe("true");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId("epic-usage-menu-item")).toBeNull();

    queryClient.clear();
  });

  it("does not clear another task's sandbox selection when the Usage trigger opens", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["host.usage.summary"]);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-fixture-1", username: "viewer" },
    });
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    renderEntryPoint(queryClient);
    await serveLiveEpic(controlled);
    const trigger = await screen.findByTestId("epic-usage-menu-item");
    act(() => openSandboxUsage("other-epic", "other-sandbox", "Other sandbox"));
    const foreignRequest = useSandboxUsageNavigation.getState().request;
    expect(foreignRequest).toMatchObject({
      epicId: "other-epic",
      sandboxId: "other-sandbox",
    });
    await user.click(trigger);
    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(useSandboxUsageNavigation.getState().request).toBe(foreignRequest);
    queryClient.clear();
  });

  it("opens the scoped panel on click and fetches the real cost figure only then", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["host.usage.summary"]);
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0, staleTime: 60_000 },
      },
    });
    const user = userEvent.setup();

    renderEntryPoint(queryClient);

    await serveLiveEpic(controlled);

    const entryPoint = await screen.findByTestId("epic-usage-menu-item");
    expect(usageSummaryCallCount.current).toBe(0);

    await user.click(entryPoint);

    const costFigure = await screen.findByTestId("usage-cost-figure");
    expect(costFigure.textContent).toContain("$0.11");
    expect(usageSummaryCallCount.current).toBeGreaterThan(0);
    // Scope, not just traffic: a host-wide request would answer with every
    // epic's usage and this panel would show it under one epic's name.
    expect(usageSummaryRequests.at(0)).toMatchObject({
      epicId: EPIC_ID,
      owner: null,
    });

    queryClient.clear();
  });
});
