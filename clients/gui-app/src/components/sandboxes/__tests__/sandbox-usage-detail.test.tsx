import { setMobileApp } from "@/lib/mobile-app";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteAwareOwnerIdentity } from "@/lib/host/transport-key";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import {
  recordStreamClientIdentity,
  recordStreamClientViewer,
} from "@/lib/host/stream-runtime-context";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type {
  ResourcesProjectionPayload,
  ResourcesStreamClientOptions,
} from "@traycer-clients/shared/host-transport/resources-stream-client";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxCostFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { getEChartsMockInstances } from "../../../../__tests__/test-browser-apis";
import type { UsageChartOption } from "@/lib/usage-analytics/usage-chart-option";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { SandboxUsageDetail } from "@/components/sandboxes/sandbox-usage-detail";
import { GlobalResourcesStreamMount } from "@/providers/resources-stream-mount";
import { resourcesRegistry } from "@/stores/resources/resources-registry";
import { RESOURCES_SUSPEND_GRACE_MS } from "@/stores/resources/resources-window-suspension";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { useSandboxGuestReading } from "@/hooks/sandboxes/use-sandbox-guest-reading";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxUsageNavigation } from "@/stores/sandboxes/sandbox-usage-navigation";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const fake = vi.hoisted(() => ({
  rows: [] as SandboxSummary[],
  streams: [] as {
    options: ResourcesStreamClientOptions;
    close: Mock;
    setDemand: Mock;
  }[],
  bindings: new Map<
    string,
    { hostId: string; wsStreamClient: IHostStreamClient<HostStreamRpcRegistry> }
  >(),
  auth: { getSandbox: vi.fn() },
  costError: false,
  cost: null as SandboxCost | null,
  readsEnabled: true,
  recoveryListeners: new Set<(kind: AvailabilityRecoveryKind) => void>(),
  hostVersion: "1.0.0",
  hostRowListeners: new Set<() => void>(),
  listFetching: false,
  listError: false,
  taskHostsRefused: false,
  taskHosts: [] as string[],
  taskHostsResolved: true,
  endedHosts: [] as string[],
  lifetimeAwakeMinutes: 185 as number | null,
  reportLoading: false,
  dailyCharges: null as {
    coverage: "complete" | "partial";
    days: readonly { date: string; settledAmountMc: number }[];
    windowDays: number;
    timezone: string;
    fromAtMs: number;
    toAtMs: number;
  } | null,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/resources-stream-client",
  () => ({
    ResourcesStreamClient: class {
      readonly close = vi.fn();
      readonly setDemand = vi.fn();
      constructor(options: ResourcesStreamClientOptions) {
        fake.streams.push({
          options,
          close: this.close,
          setDemand: this.setDemand,
        });
      }
    },
  }),
);
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => fake.bindings.get("host-a")?.wsStreamClient ?? null,
  useStreamHostId: () => "host-a",
}));
vi.mock("@/hooks/resources/use-global-resources-unsupported", () => ({
  useGlobalResourcesPreCheckUnsupported: () => false,
  useGlobalResourcesUnsupported: () => false,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: (hostId: string | null) =>
    hostId === "host-a" ? DIRECTORY_A : null,
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: (hostId: string) =>
      hostId === "host-a"
        ? { ...DIRECTORY_A, version: fake.hostVersion }
        : null,
    subscribeHostRowChanged: (hostId: string, listener: () => void) => {
      if (hostId !== "host-a") return () => undefined;
      fake.hostRowListeners.add(listener);
      return () => {
        fake.hostRowListeners.delete(listener);
      };
    },
  }),
);
vi.mock("@/lib/host", () => {
  const binding = { auth: fake.auth };
  return { useHostBinding: () => binding };
});
vi.mock("@/lib/usage-analytics/viewer-timezone", () => ({
  getViewerTimeZone: () => "UTC",
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: fake.rows },
    isSuccess: true,
    isError: fake.listError,
    isFetching: fake.listFetching,
    dataUpdatedAt: 100,
  }),
  useSandboxReadsEnabled: () => fake.readsEnabled,
}));
vi.mock("@/hooks/epic/use-task-hosts-view", () => ({
  useTaskHostsView: () => {
    if (fake.taskHostsRefused) return { kind: "error", retry: () => undefined };
    if (!fake.taskHostsResolved) return { kind: "none" };
    return {
      kind: "hosts",
      hosts: fake.taskHosts.map((hostId) => ({
        hostId,
        sandboxEnd: fake.endedHosts.includes(hostId)
          ? {
              state: "destroyed",
              destroyedAt: 1,
              cause: "verb",
              actor: null,
              idleMinutes: null,
            }
          : null,
      })),
    };
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-cost-query", () => ({
  useSandboxCost: () => ({ data: fake.cost, isError: fake.costError }),
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: (hostId: string) =>
    fake.bindings.get(hostId) ?? null,
}));

const DIRECTORY_A: HostDirectoryEntry = {
  hostId: "host-a",
  label: "Host",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:1",
  version: null,
  transportDialability: "dialable",
};

function streamClient(
  instanceId: string,
): IHostStreamClient<HostStreamRpcRegistry> {
  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    instanceId,
    subscribe: () => {
      throw new Error("not exercised");
    },
    subscribeWithParamsProvider: () => {
      throw new Error("not exercised");
    },
    close: () => undefined,
    isClosed: () => false,
    isReady: () => false,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: (listener) => {
      fake.recoveryListeners.add(listener);
      return () => {
        fake.recoveryListeners.delete(listener);
      };
    },
    getClosedReason: () => null,
    onClosed: () => () => undefined,
  };
  recordStreamClientViewer(client, "viewer-1");
  recordStreamClientIdentity(
    client,
    remoteAwareOwnerIdentity(DIRECTORY_A, "viewer-1"),
  );
  return client;
}

const emptyProjection: ResourcesProjectionPayload = {
  epicId: "epic-1",
  sampledAt: 1,
  app: null,
  owners: [],
  epic: null,
  epics: [],
  hostTree: null,
  other: null,
  restricted: null,
};

function GuestReadout(): ReactNode {
  const guest = useSandboxGuestReading("host-a", true, "stream-a");
  return (
    <>
      <output data-testid="guest-readout">
        {guest?.guest.cpuPercent ?? "Unavailable"}
      </output>
      <output data-testid="tracked-readout">
        {guest?.trackedCount ?? "Unavailable"}
      </output>
    </>
  );
}

function UsageHarness(): ReactNode {
  const request = useSandboxUsageNavigation((state) => state.request);
  if (request === null) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => useSandboxUsageNavigation.setState({ request: null })}
      >
        Close
      </button>
      <SandboxUsageDetail
        lifetimeAwakeMinutes={fake.lifetimeAwakeMinutes}
        reportLoading={fake.reportLoading}
        dailyCharges={fake.dailyCharges}
        epicId={request.epicId}
        sandboxId={request.sandboxId}
      />
    </>
  );
}

function mountUsage(
  sandboxId: string,
  viewer: boolean,
  origin: "card" | "task",
): QueryClient {
  return mountUsageInTask(sandboxId, viewer, origin, null);
}

function mountUsageInTask(
  sandboxId: string,
  viewer: boolean,
  origin: "card" | "task",
  taskStore: OpenedStoreForTest | null,
): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  useSandboxUsageNavigation.setState({
    request: {
      epicId: "epic-1",
      sandboxId,
      name: null,
      origin,
      viewerId: "viewer-1",
    },
  });
  const usage = (
    <QueryClientProvider client={queryClient}>
      <ChatViewerContext value={viewer}>
        <UsageHarness />
      </ChatViewerContext>
    </QueryClientProvider>
  );
  render(
    taskStore === null ? (
      usage
    ) : (
      <EpicSessionContext.Provider value={taskStore}>
        {usage}
      </EpicSessionContext.Provider>
    ),
  );
  return queryClient;
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer-1", username: "Viewer" },
  });
  fake.rows = [
    sandboxSummaryFixture({
      id: "a",
      hostId: "host-a",
      displayName: "Sandbox A",
      state: "awake",
    }),
    sandboxSummaryFixture({
      id: "b",
      hostId: "host-b",
      displayName: "Sandbox B",
      state: "awake",
    }),
    sandboxSummaryFixture({
      id: "sleeping",
      hostId: "host-sleeping",
      displayName: "Sleeping",
      state: "suspended",
    }),
  ];
  fake.taskHosts = fake.rows.map((row) => row.hostId);
  fake.taskHostsResolved = true;
  fake.taskHostsRefused = false;
  fake.listFetching = false;
  fake.listError = false;
  fake.endedHosts = [];
  fake.dailyCharges = null;
  fake.lifetimeAwakeMinutes = 185;
  fake.reportLoading = false;
  fake.costError = false;
  fake.cost = null;
  fake.readsEnabled = true;
  fake.streams.length = 0;
  fake.recoveryListeners.clear();
  fake.hostVersion = "1.0.0";
  fake.hostRowListeners.clear();
  fake.bindings.clear();
  for (const row of fake.rows) {
    fake.bindings.set(row.hostId, {
      hostId: row.hostId,
      wsStreamClient: streamClient(`stream-${row.id}`),
    });
  }
  fake.auth.getSandbox.mockReset();
  fake.auth.getSandbox.mockImplementation((id: string) =>
    Promise.resolve({
      kind: "ok",
      sandbox: fake.rows.find((row) => row.id === id),
    }),
  );
});

afterEach(() => {
  setMobileApp(false);
  cleanup();
  resourcesRegistry.disposeAll();
  vi.useRealTimers();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useSandboxUsageNavigation.setState({ request: null });
});

describe("sandbox resource history", () => {
  it("says the sandbox's whole size and when it suspends", async () => {
    fake.rows = [
      sandboxSummaryFixture({
        id: "a",
        hostId: "host-a",
        displayName: "Sandbox A",
        idleMinutes: 45,
      }),
    ];
    mountUsage("a", false, "task");

    await screen.findByText("awake · Linux · 2 vCPU · 4 GB");
    expect(screen.getByText("Suspends after 45 idle min")).toBeDefined();
  });

  it("leaves installed mobile usage unchanged", async () => {
    setMobileApp(true);
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    expect(screen.queryByRole("heading", { name: "Resources" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Range" })).toBeNull();
  });

  it("starts at 24 hours and changes the selected range", async () => {
    mountUsage("a", false, "task");
    await screen.findByRole("heading", { name: "Resources" });
    expect(screen.getByRole("group", { name: "Range" })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "24h" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    expect(
      screen.getByRole("button", { name: "7d" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "24h" }).getAttribute("aria-pressed"),
    ).toBe("false");
  });
});

describe("sandbox usage resource subscriptions", () => {
  it.each(["detail", "monitor"] as const)(
    "shares the monitor and detail stream when %s closes first",
    async (firstToClose) => {
      const monitor = render(<GlobalResourcesStreamMount interactive />);
      mountUsage("a", false, "task");
      await screen.findByText("Loading running processes…");
      expect(fake.streams).toHaveLength(1);
      const stream = fake.streams[0];
      expect(stream.setDemand).toHaveBeenLastCalledWith("interactive");
      if (firstToClose === "detail") {
        act(() => useSandboxUsageNavigation.setState({ request: null }));
        expect(stream.close).not.toHaveBeenCalled();
        expect(stream.setDemand).toHaveBeenLastCalledWith("interactive");
        monitor.unmount();
      } else {
        monitor.unmount();
        expect(stream.close).not.toHaveBeenCalled();
        expect(stream.setDemand).toHaveBeenLastCalledWith("interactive");
        act(() => useSandboxUsageNavigation.setState({ request: null }));
      }
      expect(stream.close).toHaveBeenCalledTimes(1);
    },
  );

  it("replaces the shared stream on reconnect and rejects frames from its previous incarnation", async () => {
    const monitor = render(<GlobalResourcesStreamMount interactive />);
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    expect(fake.streams).toHaveLength(1);
    const first = fake.streams[0];
    act(() => first.options.callbacks.onConnectionStatus("open", null));
    act(() => first.options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    act(() => first.options.callbacks.onConnectionStatus("reconnecting", null));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    act(() => first.options.callbacks.onConnectionStatus("open", null));
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    expect(first.close).toHaveBeenCalledTimes(1);
    act(() => first.options.callbacks.onUpdate(emptyProjection));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    act(() => fake.streams[1].options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    monitor.unmount();
    act(() => useSandboxUsageNavigation.setState({ request: null }));
    expect(fake.streams[1].close).toHaveBeenCalledTimes(1);
  });

  it("fences replaced transports and promotes the previous publisher only after a fresh frame", async () => {
    const monitor = render(
      <>
        <GlobalResourcesStreamMount interactive />
        <GuestReadout />
      </>,
    );
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    expect(fake.streams).toHaveLength(1);
    const first = fake.streams[0];
    const owner: ResourcesProjectionPayload["owners"][number] = {
      owner: {
        kind: "terminal",
        hostId: "host-a",
        epicId: "epic-1",
        ownerId: "terminal-1",
      },
      sampledAt: 1,
      rootPids: [100],
      harnessId: null,
      managedCommand: null,
      activeProcessName: "Shell",
      processCount: 1,
      cpuPercent: 12,
      rssBytes: null,
      pssBytes: null,
      privateBytes: null,
      processes: [],
    };
    const frame = (
      cpuPercent: number,
      sampleOffset: number,
    ): ResourcesProjectionPayload => ({
      ...emptyProjection,
      owners: [
        owner,
        { ...owner, owner: { ...owner.owner, ownerId: "terminal-2" } },
        {
          ...owner,
          owner: { ...owner.owner, ownerId: "idle" },
          processCount: 0,
        },
      ],
      guest: {
        sampledAt: Date.now() + sampleOffset,
        cpuPercent,
        memoryUsedBytes: 1024,
        memoryTotalBytes: 2048,
      },
    });
    act(() => first.options.callbacks.onConnectionStatus("open", null));
    act(() => first.options.callbacks.onSnapshot(frame(25, 1)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("25");
    expect(screen.getByTestId("tracked-readout").textContent).toBe("2");
    expect(screen.getByText("25%")).toBeDefined();

    fake.bindings.set("host-a", {
      hostId: "host-a",
      wsStreamClient: streamClient("replacement"),
    });
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: null,
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    const second = fake.streams[1];
    act(() => second.options.callbacks.onConnectionStatus("open", null));
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");
    expect(screen.getByTestId("tracked-readout").textContent).toBe(
      "Unavailable",
    );
    expect(screen.queryByText("25%")).toBeNull();
    act(() => first.options.callbacks.onUpdate(frame(30, 2)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");
    act(() => second.options.callbacks.onSnapshot(frame(40, 3)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");
    expect(screen.getByText("40%")).toBeDefined();
    act(() => first.options.callbacks.onUpdate(frame(50, 4)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");

    act(() =>
      second.options.callbacks.onConnectionStatus("reconnecting", null),
    );
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");
    act(() => first.options.callbacks.onUpdate(frame(35, 5)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("35");
    act(() => second.options.callbacks.onConnectionStatus("open", null));
    await waitFor(() => expect(fake.streams).toHaveLength(3));
    const third = fake.streams[2];
    expect(screen.getByTestId("guest-readout").textContent).toBe("35");
    act(() => second.options.callbacks.onUpdate(frame(60, 6)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("35");
    act(() => third.options.callbacks.onConnectionStatus("open", null));
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");
    act(() => third.options.callbacks.onSnapshot(frame(45, 7)));
    expect(screen.getByText("45%")).toBeDefined();

    act(() => useSandboxUsageNavigation.setState({ request: null }));
    expect(third.close).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");
    act(() => third.options.callbacks.onUpdate(frame(60, 8)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("Unavailable");
    act(() => first.options.callbacks.onUpdate(frame(35, 9)));
    expect(screen.getByTestId("guest-readout").textContent).toBe("35");
    monitor.unmount();
    expect(first.close).toHaveBeenCalledTimes(1);
  });

  it("reopens a terminally closed shared stream when the monitor returns while detail remains", async () => {
    const monitor = render(<GlobalResourcesStreamMount interactive />);
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    expect(fake.streams).toHaveLength(1);
    const first = fake.streams[0];
    act(() => first.options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    act(() => first.options.callbacks.onConnectionStatus("closed", null));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    monitor.unmount();
    const reopenedMonitor = render(<GlobalResourcesStreamMount interactive />);
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    expect(first.close).toHaveBeenCalledTimes(1);
    act(() => first.options.callbacks.onUpdate(emptyProjection));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    act(() => fake.streams[1].options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    reopenedMonitor.unmount();
    act(() => useSandboxUsageNavigation.setState({ request: null }));
    expect(fake.streams[1].close).toHaveBeenCalledTimes(1);
  });

  it("recovers an unsupported terminal stream after host recovery without restarting a healthy stream", async () => {
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    const first = fake.streams[0];
    act(() => {
      first.options.callbacks.onScopeSupport("unsupported");
      first.options.callbacks.onConnectionStatus("closed", null);
    });
    expect(screen.getByText(/older version of Traycer/)).toBeDefined();
    act(() => {
      for (const listener of [...fake.recoveryListeners]) listener("reconnect");
    });
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    expect(first.close).toHaveBeenCalledTimes(1);
    const second = fake.streams[1];
    act(() => {
      second.options.callbacks.onScopeSupport("supported");
      second.options.callbacks.onConnectionStatus("open", null);
      second.options.callbacks.onSnapshot(emptyProjection);
    });
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    act(() => {
      for (const listener of [...fake.recoveryListeners]) listener("reconnect");
    });
    expect(fake.streams).toHaveLength(2);
    expect(second.close).not.toHaveBeenCalled();
    expect(screen.getByText("No tracked processes.")).toBeDefined();
  });

  it("retries a sole unsupported closed stream on host version change but leaves a healthy stream alone", async () => {
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    const first = fake.streams[0];
    act(() => {
      first.options.callbacks.onScopeSupport("unsupported");
      first.options.callbacks.onConnectionStatus("closed", null);
    });
    expect(screen.getByText(/older version of Traycer/)).toBeDefined();
    expect(fake.hostRowListeners.size).toBeGreaterThan(0);
    act(() => {
      fake.hostVersion = "1.1.0";
      for (const listener of [...fake.hostRowListeners]) listener();
    });
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    expect(first.close).toHaveBeenCalledTimes(1);
    const second = fake.streams[1];
    act(() => {
      second.options.callbacks.onScopeSupport("supported");
      second.options.callbacks.onConnectionStatus("open", null);
      second.options.callbacks.onSnapshot(emptyProjection);
    });
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    act(() => {
      fake.hostVersion = "1.2.0";
      for (const listener of [...fake.hostRowListeners]) listener();
    });
    expect(fake.streams).toHaveLength(2);
    expect(second.close).not.toHaveBeenCalled();
    expect(screen.getByText("No tracked processes.")).toBeDefined();
  });

  it("shows loading while a version-change replacement awaits its first frame", async () => {
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    const first = fake.streams[0];
    expect(fake.hostRowListeners.size).toBeGreaterThan(0);
    act(() => {
      fake.hostVersion = "1.1.0";
      for (const listener of [...fake.hostRowListeners]) listener();
    });
    expect(fake.streams).toHaveLength(1);
    act(() => {
      first.options.callbacks.onScopeSupport("unsupported");
      first.options.callbacks.onConnectionStatus("closed", null);
    });
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Loading running processes…")).toBeDefined();
    expect(screen.queryByText(/older version of Traycer/)).toBeNull();
    act(() => {
      fake.streams[1].options.callbacks.onScopeSupport("supported");
      fake.streams[1].options.callbacks.onConnectionStatus("open", null);
      fake.streams[1].options.callbacks.onSnapshot(emptyProjection);
    });
    expect(screen.getByText("No tracked processes.")).toBeDefined();
  });

  it("opens one replacement when version change and availability recovery coincide", async () => {
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    const first = fake.streams[0];
    act(() => {
      first.options.callbacks.onScopeSupport("unsupported");
      first.options.callbacks.onConnectionStatus("closed", null);
    });
    expect(screen.getByText(/older version of Traycer/)).toBeDefined();
    expect(fake.hostRowListeners.size).toBeGreaterThan(0);
    expect(fake.recoveryListeners.size).toBeGreaterThan(0);
    act(() => {
      fake.hostVersion = "1.1.0";
      for (const listener of [...fake.hostRowListeners]) listener();
      for (const listener of [...fake.recoveryListeners]) listener("reconnect");
    });
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    expect(first.close).toHaveBeenCalledTimes(1);
    await act(async () => {
      fake.streams[1].options.callbacks.onScopeSupport("unsupported");
      fake.streams[1].options.callbacks.onConnectionStatus("closed", null);
      await Promise.resolve();
    });
    expect(screen.getByText(/older version of Traycer/)).toBeDefined();
    expect(fake.streams).toHaveLength(2);
  });

  it("joins duplicate retries of a failed refresh and keeps denial non-retryable", async () => {
    const sandbox = fake.rows[0];
    const pending = Promise.withResolvers<{
      kind: "network-error";
      detail: string;
    }>();
    const automatic = Promise.withResolvers<{ kind: "unauthorized" }>();
    fake.auth.getSandbox.mockResolvedValueOnce({ kind: "ok", sandbox });
    fake.auth.getSandbox.mockResolvedValueOnce({
      kind: "network-error",
      detail: "temporary network error",
    });
    fake.auth.getSandbox.mockReturnValueOnce(pending.promise);
    fake.auth.getSandbox.mockReturnValueOnce(automatic.promise);
    const queryClient = mountUsage("a", false, "task");
    await screen.findByRole("heading", { name: "Sandbox A" });
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["auth", "sandbox", "detail"],
      });
    });
    const retry = await screen.findByRole("button", { name: /^Retry$/ });
    expect(fake.auth.getSandbox).toHaveBeenCalledTimes(2);
    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    await waitFor(() => expect(fake.auth.getSandbox).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("button", { name: /^Retry$/ })).toBe(retry);
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    fireEvent.click(retry);
    expect(fake.auth.getSandbox).toHaveBeenCalledTimes(3);
    await act(async () => {
      pending.resolve({
        kind: "network-error",
        detail: "temporary network error",
      });
      await pending.promise;
    });
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
    let refresh: Promise<void> | undefined;
    act(() => {
      refresh = queryClient.refetchQueries({
        queryKey: ["auth", "sandbox", "detail"],
      });
    });
    await waitFor(() => expect(fake.auth.getSandbox).toHaveBeenCalledTimes(4));
    expect(screen.getByRole("button", { name: /^Retry$/ })).toBe(retry);
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    fireEvent.click(retry);
    expect(fake.auth.getSandbox).toHaveBeenCalledTimes(4);
    await act(async () => {
      automatic.resolve({ kind: "unauthorized" });
      await refresh;
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Retry$/ })).toBeNull(),
    );
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(fake.auth.getSandbox).toHaveBeenCalledTimes(4);
  });

  it("retries a transient sandbox read but does not offer retry for denied access", async () => {
    const user = userEvent.setup();
    const sandbox = fake.rows[0];
    fake.auth.getSandbox.mockResolvedValueOnce({
      kind: "network-error",
      detail: "temporary network error",
    });
    fake.auth.getSandbox.mockResolvedValueOnce({ kind: "ok", sandbox });
    const queryClient = mountUsage("a", false, "task");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(fake.streams).toHaveLength(0);
    await user.click(await screen.findByRole("button", { name: /^Retry$/ }));
    await screen.findByText("Loading running processes…");
    expect(fake.auth.getSandbox).toHaveBeenCalledTimes(2);
    expect(fake.streams).toHaveLength(1);

    fake.auth.getSandbox.mockResolvedValueOnce({ kind: "unauthorized" });
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "b",
          name: null,
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    await waitFor(() => expect(fake.auth.getSandbox).toHaveBeenCalledWith("b"));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Retry$/ })).toBeNull();
    expect(fake.streams[0].close).toHaveBeenCalledTimes(1);
    expect(fake.streams).toHaveLength(1);
  });

  it("does not offer retry for a superseded authentication read", async () => {
    fake.auth.getSandbox.mockRejectedValueOnce(new SupersededAuthEraError());
    const queryClient = mountUsage("a", false, "task");
    await waitFor(() => expect(fake.auth.getSandbox).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Retry$/ })).toBeNull();
    expect(fake.streams).toHaveLength(0);
  });

  it("labels picker rows with each sandbox lifecycle state", async () => {
    mountUsage("a", false, "task");
    const awake = await screen.findByRole("button", { name: /Sandbox A/ });
    const sleeping = screen.getByRole("button", { name: /Sleeping/ });
    expect(awake.textContent).toMatch(/awake/i);
    expect(sleeping.textContent).toMatch(/suspended/i);
  });

  it("shows the current awake stint from its transition and lifetime awake only once", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_800_000_000_000 });
    fake.rows = fake.rows.map((row) =>
      row.id === "a"
        ? { ...row, lastTransitionAt: 1_800_000_000_000 - 5 * 60_000 }
        : row,
    );
    mountUsage("a", false, "task");
    const heading = await screen.findByRole("heading", { name: "Sandbox A" });
    const detail = heading.closest("section");
    if (detail === null) throw new Error("selected sandbox section is missing");
    expect(within(detail).getByText("5m")).toBeDefined();
    expect(within(detail).getAllByText(/3h 5m/)).toHaveLength(1);
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "sleeping",
          name: "Sleeping",
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    await screen.findByText("Not running");
    const sleepingHeading = screen.getByRole("heading", { name: "Sleeping" });
    const sleepingDetail = sleepingHeading.closest("section");
    if (sleepingDetail === null)
      throw new Error("selected sandbox section is missing");
    expect(within(sleepingDetail).queryByText("5m")).toBeNull();
    const awakeMetric = within(sleepingDetail).getByText("Awake").parentElement;
    if (awakeMetric === null) throw new Error("missing awake metric");
    expect(within(awakeMetric).getByText("Unavailable")).toBeDefined();
    expect(within(sleepingDetail).getAllByText(/3h 5m/)).toHaveLength(1);
    expect(within(sleepingDetail).getByText("Not running")).toBeDefined();
  });

  it("keeps authorized processes available while report-derived values load", async () => {
    fake.reportLoading = true;
    mountUsage("a", false, "task");
    await screen.findByText("Loading running processes…");
    act(() => fake.streams[0].options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    const lifetime = screen.getByText(/Total awake time/);
    expect(
      within(lifetime).getByText("Loading…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(within(lifetime).queryByText("3h 5m")).toBeNull();
    const daily = screen.getByRole("heading", {
      name: "Daily sandbox cost",
    }).parentElement;
    if (daily === null) throw new Error("missing daily cost section");
    expect(
      within(daily).getByText("Loading…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(within(daily).queryByText("Unavailable")).toBeNull();
    fake.reportLoading = false;
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: null,
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    expect(fake.streams).toHaveLength(1);
    expect(screen.getByText("3h 5m")).toBeDefined();
  });

  it("subscribes only to the selected host, releases on switch and close, and ignores late samples", async () => {
    const user = userEvent.setup();
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    const first = fake.streams[0];
    expect(first.options.wsStreamClient).toBe(
      fake.bindings.get("host-a")?.wsStreamClient,
    );
    expect(first.options.scope).toEqual({ kind: "global" });
    expect(first.setDemand).toHaveBeenLastCalledWith("interactive");
    await user.click(screen.getByRole("button", { name: /Sandbox B/ }));
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    const second = fake.streams[1];
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.options.wsStreamClient).toBe(
      fake.bindings.get("host-b")?.wsStreamClient,
    );
    act(() => first.options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("Loading running processes…")).toBeDefined();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(second.close).toHaveBeenCalledTimes(1);
    act(() => second.options.callbacks.onUpdate(emptyProjection));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    expect(fake.streams).toHaveLength(2);
  });

  it("closes the stream and hides detail after a verified host leaves the task", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    expect(screen.getByText(/Total awake time/)).toBeDefined();
    fake.taskHosts = fake.taskHosts.filter((hostId) => hostId !== "host-a");
    act(() =>
      useSandboxUsageNavigation.setState({
        request: { epicId: "epic-1", sandboxId: "a", name: "Selected sandbox" },
      }),
    );
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(screen.queryByText(/Total awake time/)).toBeNull();
    expect(fake.streams[0].close).toHaveBeenCalledTimes(1);
  });

  it("allows an initially unbound card through its sandbox-specific authorized read", async () => {
    fake.taskHosts = fake.taskHosts.filter((hostId) => hostId !== "host-a");
    fake.cost = sandboxCostFixture({ sandboxId: "a", todayMillicredits: 1234 });
    fake.dailyCharges = {
      coverage: "complete",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: Date.UTC(2026, 11, 4),
      toAtMs: Date.UTC(2026, 11, 11),
      days: [{ date: "2026-12-10", settledAmountMc: 9876 }],
    };
    mountUsage("a", false, "card");
    await waitFor(() => expect(fake.auth.getSandbox).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    expect(screen.getByText(/Total awake time/).textContent).toContain(
      "Unavailable",
    );
    expect(screen.queryByText("3h 5m")).toBeNull();
    const daily = screen.getByRole("heading", {
      name: "Daily sandbox cost",
    }).parentElement;
    if (daily === null) throw new Error("Missing daily cost section");
    expect(within(daily).getByText("Unavailable")).toBeDefined();
    expect(within(daily).queryByTestId("usage-daily-chart")).toBeNull();
    expect(screen.getByText(/Estimated today/).textContent).toContain("$1.234");
    expect(screen.queryByText("Sandbox information unavailable.")).toBeNull();
  });

  /** Sandbox A, on no computer of the task, with this creating task. */
  function sandboxACreatedBy(createdByTaskId: string | null): void {
    fake.taskHosts = [];
    fake.rows = fake.rows.map((row) =>
      row.id === "a" ? { ...row, createdByTaskId } : row,
    );
  }

  it("shows the charges of a sandbox the task created and has no chat on", async () => {
    sandboxACreatedBy("epic-1");
    fake.dailyCharges = {
      coverage: "complete",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: Date.UTC(2026, 11, 4),
      toAtMs: Date.UTC(2026, 11, 11),
      days: [{ date: "2026-12-10", settledAmountMc: 9876 }],
    };
    mountUsage("a", false, "task");

    await waitFor(() => expect(fake.streams).toHaveLength(1));
    expect(screen.getByText(/Total awake time/).textContent).toContain("3h 5m");
    expect(await screen.findByTestId("usage-daily-chart")).toBeDefined();
    expect(screen.queryByText("Sandbox information unavailable.")).toBeNull();
  });

  it.each([
    {
      why: "the membership is unresolved",
      createdBy: "epic-1",
      resolved: false,
    },
    { why: "another task created it", createdBy: "epic-2", resolved: true },
    { why: "no task created it", createdBy: null, resolved: true },
  ])(
    "withholds a sandbox no chat of the task runs on while $why",
    async ({ createdBy, resolved }) => {
      sandboxACreatedBy(createdBy);
      fake.taskHostsResolved = resolved;
      const queryClient = mountUsage("a", false, "task");

      await waitFor(() =>
        expect(fake.auth.getSandbox).toHaveBeenCalledWith("a"),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(
        screen.getByText("Sandbox information unavailable."),
      ).toBeDefined();
      expect(screen.queryByText(/Total awake time/)).toBeNull();
      expect(fake.streams).toHaveLength(0);
    },
  );

  it.each([
    { list: "omits it", listedAt: null },
    { list: "still lists it awake", listedAt: 100 },
  ])(
    "withholds a destroyed sandbox the task created while the list $list",
    async ({ listedAt }) => {
      sandboxACreatedBy("epic-1");
      fake.dailyCharges = {
        coverage: "complete",
        windowDays: 7,
        timezone: "UTC",
        fromAtMs: Date.UTC(2026, 11, 4),
        toAtMs: Date.UTC(2026, 11, 11),
        days: [{ date: "2026-12-10", settledAmountMc: 9876 }],
      };
      const created = fake.rows[0];
      fake.auth.getSandbox.mockResolvedValue({
        kind: "ok",
        sandbox: { ...created, state: "destroyed", lastTransitionAt: 200 },
      });
      fake.rows =
        listedAt === null
          ? []
          : [{ ...created, state: "awake", lastTransitionAt: listedAt }];
      const queryClient = mountUsage("a", false, "task");

      await waitFor(() =>
        expect(fake.auth.getSandbox).toHaveBeenCalledWith("a"),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(
        screen.getByText("Sandbox information unavailable."),
      ).toBeDefined();
      expect(
        screen.queryByRole("heading", { name: created.displayName }),
      ).toBeNull();
      expect(screen.queryByText(/Total awake time/)).toBeNull();
      expect(screen.queryByText("Daily sandbox cost")).toBeNull();
      expect(screen.queryByTestId("usage-daily-chart")).toBeNull();
      expect(screen.queryByText("Resources")).toBeNull();
      expect(fake.streams).toHaveLength(0);
    },
  );

  it.each(["unresolved", "unbound"] as const)(
    "withholds a task-origin selection while membership is %s",
    async (state) => {
      if (state === "unresolved") fake.taskHostsResolved = false;
      else
        fake.taskHosts = fake.taskHosts.filter((hostId) => hostId !== "host-a");
      const queryClient = mountUsage("a", false, "task");
      await waitFor(() =>
        expect(fake.auth.getSandbox).toHaveBeenCalledWith("a"),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(
        screen.getByText("Sandbox information unavailable."),
      ).toBeDefined();
      expect(screen.queryByText(/Total awake time/)).toBeNull();
      expect(fake.streams).toHaveLength(0);
    },
  );

  it.each(["list omission", "sandbox end"] as const)(
    "hides detail when an established task binding is removed by %s",
    async (reason) => {
      const retained = fake.rows[0];
      fake.auth.getSandbox.mockResolvedValue({ kind: "ok", sandbox: retained });
      mountUsage("a", false, "task");
      await waitFor(() => expect(fake.streams).toHaveLength(1));
      if (reason === "list omission")
        fake.rows = fake.rows.filter((row) => row.id !== "a");
      else fake.endedHosts = ["host-a"];
      act(() =>
        useSandboxUsageNavigation.setState({
          request: {
            epicId: "epic-1",
            sandboxId: "a",
            name: "Selected sandbox",
            viewerId: "viewer-1",
            origin: "task",
          },
        }),
      );
      expect(
        screen.getByText("Sandbox information unavailable."),
      ).toBeDefined();
      expect(screen.queryByText(/Total awake time/)).toBeNull();
      expect(fake.streams[0].close).toHaveBeenCalledTimes(1);
    },
  );

  it("does not revive a confirmed list omission during a later refetch or failure", async () => {
    const initial = fake.rows[0];
    fake.auth.getSandbox.mockResolvedValue({ kind: "ok", sandbox: initial });
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    fake.rows = fake.rows.filter((row) => row.id !== "a");
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: "Selected sandbox",
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(fake.streams[0].close).toHaveBeenCalledTimes(1);
    for (const state of ["fetching", "error"] as const) {
      fake.listFetching = state === "fetching";
      fake.listError = state === "error";
      act(() =>
        useSandboxUsageNavigation.setState({
          request: {
            epicId: "epic-1",
            sandboxId: "a",
            name: state,
            origin: "task",
            viewerId: "viewer-1",
          },
        }),
      );
      expect(
        screen.getByText("Sandbox information unavailable."),
      ).toBeDefined();
      expect(screen.queryByText(/Total awake time/)).toBeNull();
      expect(fake.streams).toHaveLength(1);
    }
  });

  it("releases a previously authorized stream when task-host access is refused", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    fake.taskHostsRefused = true;
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: "Selected sandbox",
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(screen.queryByText(/Total awake time/)).toBeNull();
    expect(fake.streams[0].close).toHaveBeenCalledTimes(1);
  });

  it("hides the previous viewer's navigation hint after identity changes", () => {
    fake.taskHostsResolved = false;
    fake.auth.getSandbox.mockResolvedValue({ kind: "unauthorized" });
    mountUsage("a", false, "card");
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: "Private sandbox name",
          origin: "card",
          viewerId: "viewer-1",
        },
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Private sandbox name" }),
    ).toBeDefined();
    act(() =>
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "viewer-2", username: "Viewer 2" },
      }),
    );
    expect(screen.queryByText("Private sandbox name")).toBeNull();
    expect(screen.getByRole("heading", { name: /^Sandbox$/ })).toBeDefined();
  });

  it("requests a fresh stream after reconnect and ignores the old stream's late samples", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    const first = fake.streams[0];
    act(() => first.options.callbacks.onConnectionStatus("open", null));
    act(() => first.options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    act(() => first.options.callbacks.onConnectionStatus("reconnecting", null));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    act(() => first.options.callbacks.onConnectionStatus("open", null));
    await waitFor(() => expect(fake.streams).toHaveLength(2));
    expect(first.close).toHaveBeenCalledTimes(1);
    act(() => first.options.callbacks.onUpdate(emptyProjection));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    act(() => fake.streams[1].options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
  });

  it("hides cached selected data and releases its stream as soon as reads are disabled", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    act(() => fake.streams[0].options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    fake.readsEnabled = false;
    act(() =>
      useSandboxUsageNavigation.setState({
        request: { epicId: "epic-1", sandboxId: "a", name: "Selected sandbox" },
      }),
    );
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    expect(fake.streams[0].close).toHaveBeenCalledTimes(1);
    act(() => fake.streams[0].options.callbacks.onUpdate(emptyProjection));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
  });

  it("releases the stream when a newer live list reports suspension", async () => {
    const initial = fake.rows[0];
    fake.auth.getSandbox.mockResolvedValue({ kind: "ok", sandbox: initial });
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    fake.rows = fake.rows.map((row) =>
      row.id === "a"
        ? {
            ...row,
            state: "suspended",
            lastTransitionAt: row.lastTransitionAt + 1,
          }
        : row,
    );
    act(() =>
      useSandboxUsageNavigation.setState({
        request: { epicId: "epic-1", sandboxId: "a", name: "Selected sandbox" },
      }),
    );
    expect(await screen.findByText("Not running")).toBeDefined();
    expect(fake.streams[0].close).toHaveBeenCalledTimes(1);
    expect(fake.streams).toHaveLength(1);
    fake.listError = true;
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: "Selected sandbox",
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    expect(screen.getByText("Sandbox information unavailable.")).toBeDefined();
    expect(screen.queryByText("Not running")).toBeNull();
    expect(screen.queryByText("Loading running processes…")).toBeNull();
    expect(fake.streams).toHaveLength(1);
  });

  it("does not let an older awake list override a newer suspended authorized read", async () => {
    const listed = fake.rows[0];
    fake.auth.getSandbox.mockResolvedValue({
      kind: "ok",
      sandbox: {
        ...listed,
        state: "suspended",
        lastTransitionAt: listed.lastTransitionAt + 1,
      },
    });
    mountUsage("a", false, "task");
    expect(await screen.findByText("Not running")).toBeDefined();
    expect(fake.streams).toHaveLength(0);
  });

  it("uses a fresh list rename when transition time and state agree", async () => {
    const original = fake.rows[0];
    fake.auth.getSandbox.mockResolvedValue({ kind: "ok", sandbox: original });
    mountUsage("a", false, "task");
    await screen.findByRole("heading", { name: "Sandbox A" });
    fake.rows = fake.rows.map((row) =>
      row.id === "a" ? { ...row, displayName: "Renamed sandbox" } : row,
    );
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: null,
          origin: "task",
          viewerId: "viewer-1",
        },
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Renamed sandbox" }),
    ).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Sandbox A" })).toBeNull();
  });

  it.each(["state", "host"] as const)(
    "withholds equal-time state or host disagreement: %s",
    async (conflict) => {
      const listed = fake.rows[0];
      fake.auth.getSandbox.mockResolvedValue({
        kind: "ok",
        sandbox:
          conflict === "state"
            ? { ...listed, state: "suspended" }
            : { ...listed, hostId: "different-host" },
      });
      const queryClient = mountUsage("a", false, "task");
      await waitFor(() =>
        expect(fake.auth.getSandbox).toHaveBeenCalledWith("a"),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(
        screen.getByText("Sandbox information unavailable."),
      ).toBeDefined();
      expect(screen.queryByText(/Total awake time/)).toBeNull();
      expect(fake.streams).toHaveLength(0);
    },
  );

  it("clears the old projection when the same host gets a replacement binding", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    const first = fake.streams[0];
    act(() => first.options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    fake.bindings.set("host-a", {
      hostId: "host-a",
      wsStreamClient: streamClient("stream-a-replacement"),
    });
    act(() =>
      useSandboxUsageNavigation.setState({
        request: { epicId: "epic-1", sandboxId: "a", name: "Selected sandbox" },
      }),
    );
    expect(fake.streams).toHaveLength(2);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Loading running processes…")).toBeDefined();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    act(() => first.options.callbacks.onUpdate(emptyProjection));
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    act(() => fake.streams[1].options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
  });

  it("shows tracked owner and process readings with their coverage boundary", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    const projection: ResourcesProjectionPayload = {
      ...emptyProjection,
      owners: [
        {
          owner: {
            kind: "managed-command",
            hostId: "host-a",
            epicId: "epic-1",
            ownerId: "command-1",
          },
          sampledAt: 1,
          rootPids: [100],
          harnessId: null,
          managedCommand: {
            commandId: "command-1",
            monitoring: true,
            description: "Run checks",
            createdByAgentId: "agent-1",
          },
          activeProcessName: "node",
          processCount: 1,
          cpuPercent: 12,
          rssBytes: 100 * 1024 * 1024,
          pssBytes: null,
          privateBytes: null,
          processes: [
            {
              pid: 100,
              parentPid: null,
              rootPid: 100,
              name: "node",
              command: null,
              cpuPercent: 5,
              rssBytes: null,
              pssBytes: null,
              privateBytes: null,
              descriptor: null,
            },
          ],
        },
      ],
    };
    act(() => fake.streams[0].options.callbacks.onSnapshot(projection));
    expect(screen.getByText("One-off commands aren't included.")).toBeDefined();
    expect(screen.getByText("Run checks")).toBeDefined();
    expect(screen.getByText("Command")).toBeDefined();
    expect(screen.getByText("node")).toBeDefined();
    expect(screen.getByText("12% · 100 MB")).toBeDefined();
    expect(screen.getByText("5.0% · Unavailable")).toBeDefined();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    expect(screen.queryByText("5.0% · 0 B")).toBeNull();
  });

  it.each([false, true])(
    "keeps command and terminal owners read-only after selection changes (viewer: %s)",
    async (viewer) => {
      const user = userEvent.setup();
      mountUsage("a", viewer, "task");
      await waitFor(() => expect(fake.streams).toHaveLength(1));
      const command: ResourcesProjectionPayload["owners"][number] = {
        owner: {
          kind: "managed-command",
          hostId: "host-a",
          epicId: "epic-1",
          ownerId: "command-1",
        },
        sampledAt: 1,
        rootPids: [100],
        harnessId: null,
        managedCommand: {
          commandId: "command-1",
          monitoring: true,
          description: "Run checks",
          createdByAgentId: "agent-1",
        },
        activeProcessName: "node",
        processCount: 1,
        cpuPercent: 12,
        rssBytes: null,
        pssBytes: null,
        privateBytes: null,
        processes: [],
      };
      const terminal: ResourcesProjectionPayload["owners"][number] = {
        ...command,
        owner: {
          kind: "terminal",
          hostId: "host-a",
          epicId: "another-epic",
          ownerId: "terminal-1",
        },
        managedCommand: null,
        activeProcessName: "Shell",
      };
      act(() =>
        fake.streams[0].options.callbacks.onSnapshot({
          ...emptyProjection,
          owners: [command, terminal],
        }),
      );
      const processSection = screen
        .getByRole("heading", { name: "Your running processes" })
        .closest("section");
      if (processSection === null) throw new Error("Missing process section");
      expect(within(processSection).getByText("Run checks")).toBeDefined();
      expect(within(processSection).getByText("Shell")).toBeDefined();
      expect(within(processSection).queryAllByRole("button")).toEqual([]);

      await user.click(screen.getByRole("button", { name: /Sandbox B/ }));
      await waitFor(() => expect(fake.streams).toHaveLength(2));
      act(() =>
        fake.streams[1].options.callbacks.onSnapshot({
          ...emptyProjection,
          owners: [
            { ...command, owner: { ...command.owner, hostId: "host-b" } },
            { ...terminal, owner: { ...terminal.owner, hostId: "host-b" } },
          ],
        }),
      );
      const switchedSection = screen
        .getByRole("heading", { name: "Your running processes" })
        .closest("section");
      if (switchedSection === null)
        throw new Error("Missing switched process section");
      expect(within(switchedSection).getByText("Run checks")).toBeDefined();
      expect(within(switchedSection).getByText("Shell")).toBeDefined();
      expect(within(switchedSection).queryAllByRole("button")).toEqual([]);
    },
  );

  it("plots complete selected-window daily charges including a negative correction and preserves exact amounts", async () => {
    fake.dailyCharges = {
      coverage: "complete",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: Date.UTC(2026, 11, 8),
      toAtMs: Date.UTC(2026, 11, 11),
      days: [
        { date: "2026-12-09", settledAmountMc: 12345 },
        { date: "2026-12-10", settledAmountMc: -250 },
      ],
    };
    mountUsage("sleeping", false, "task");
    expect(
      await screen.findByRole("heading", { name: "Daily sandbox cost" }),
    ).toBeDefined();
    expect(await screen.findByTestId("usage-daily-chart")).toBeDefined();
    await waitFor(() => {
      const option = getEChartsMockInstances().at(-1)?.options.at(-1);
      expect(option).toBeDefined();
      if (option === undefined) throw new Error("No daily chart option");
      const chart = option as UsageChartOption;
      const series = Array.isArray(chart.series)
        ? chart.series
        : [chart.series];
      expect(series[0]?.data).toEqual([0, 12.345, -0.25]);
    });
    const exactTable = screen.getByRole("table", {
      name: "Settled sandbox charges",
    });
    expect(within(exactTable).getAllByRole("row")).toHaveLength(4);
    const filledDay = within(exactTable).getByRole("row", { name: /Dec 8/ });
    expect(within(filledDay).getByText("$0.00")).toBeDefined();
    expect(within(exactTable).getByText("Dec 9")).toBeDefined();
    expect(within(exactTable).getByText("Dec 10")).toBeDefined();
    expect(screen.getByTestId("usage-daily-chart-data-table")).toBe(exactTable);
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(within(exactTable).getByText("$12.345")).toBeDefined();
    expect(within(exactTable).getByText("-$0.25")).toBeDefined();
  });

  it("shows all eight local dates intersected by a seven-day response interval", async () => {
    fake.dailyCharges = {
      coverage: "complete",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: Date.UTC(2026, 11, 1, 12),
      toAtMs: Date.UTC(2026, 11, 8, 12),
      days: [
        { date: "2026-12-01", settledAmountMc: 1250 },
        { date: "2026-12-08", settledAmountMc: 2500 },
      ],
    };
    mountUsage("sleeping", false, "task");
    const table = await screen.findByRole("table", {
      name: "Settled sandbox charges",
    });
    expect(within(table).getAllByRole("row")).toHaveLength(9);
    const first = within(table).getByRole("row", { name: /Dec 1/ });
    const last = within(table).getByRole("row", { name: /Dec 8/ });
    expect(within(first).getByText("$1.25")).toBeDefined();
    expect(within(last).getByText("$2.50")).toBeDefined();
  });

  it("shows available daily charges while catching up and leaves unknown dates unavailable", async () => {
    fake.dailyCharges = {
      coverage: "partial",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: Date.UTC(2026, 11, 8),
      toAtMs: Date.UTC(2026, 11, 12),
      days: [
        { date: "2026-12-09", settledAmountMc: 12345 },
        { date: "2026-12-11", settledAmountMc: 0 },
      ],
    };
    mountUsage("sleeping", false, "task");
    const heading = await screen.findByRole("heading", {
      name: "Daily sandbox cost",
    });
    const section = heading.parentElement;
    if (section === null) throw new Error("Missing daily cost section");
    expect(
      within(section).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    const table = await within(section).findByRole("table", {
      name: "Settled sandbox charges",
    });
    const missingFirst = within(table).getByRole("row", { name: /Dec 8/ });
    const known = within(table).getByRole("row", { name: /Dec 9/ });
    const missingSecond = within(table).getByRole("row", { name: /Dec 10/ });
    const zero = within(table).getByRole("row", { name: /Dec 11/ });
    expect(within(missingFirst).getByText("Unavailable")).toBeDefined();
    expect(within(known).getByText("$12.345")).toBeDefined();
    expect(within(missingSecond).getByText("Unavailable")).toBeDefined();
    expect(within(zero).getByText("$0.00")).toBeDefined();
    expect(screen.getAllByRole("table")).toHaveLength(1);
    await waitFor(() => {
      const option = getEChartsMockInstances().at(-1)?.options.at(-1);
      if (option === undefined) throw new Error("No daily chart option");
      const chart = option as UsageChartOption;
      const series = Array.isArray(chart.series)
        ? chart.series
        : [chart.series];
      expect(series[0]?.data).toEqual([null, 12.345, null, 0]);
      expect(series[0]?.showSymbol).toBe(true);
      const tooltip = Array.isArray(chart.tooltip)
        ? chart.tooltip[0]
        : chart.tooltip;
      const format = tooltip?.formatter;
      if (typeof format !== "function")
        throw new Error("Missing daily chart tooltip");
      const point = {
        componentType: "series",
        componentSubType: "line",
        componentIndex: 0,
        seriesName: "Sandbox",
        name: "Dec 9",
        dataIndex: 1,
        data: 12.345,
        value: 12.345,
        color: "var(--usage-series-1)",
        $vars: [],
      };
      expect(format([point], "", () => undefined)).toContain("$12.345");
      const missing = format(
        [
          {
            ...point,
            name: "Dec 8",
            dataIndex: 0,
            data: null,
            value: undefined,
          },
        ],
        "",
        () => undefined,
      );
      expect(missing).toContain("Unavailable");
      expect(missing).not.toContain("$0.00");
      const explicitZero = format(
        [{ ...point, name: "Dec 11", dataIndex: 3, data: 0, value: 0 }],
        "",
        () => undefined,
      );
      expect(explicitZero).toContain("$0.00");
      expect(explicitZero).not.toContain("Unavailable");
    });
  });

  it("keeps an isolated known day visible on a partial multi-day chart", async () => {
    fake.dailyCharges = {
      coverage: "partial",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: Date.UTC(2026, 11, 8),
      toAtMs: Date.UTC(2026, 11, 11),
      days: [{ date: "2026-12-09", settledAmountMc: 1250 }],
    };
    mountUsage("sleeping", false, "task");
    const table = await screen.findByRole("table", {
      name: "Settled sandbox charges",
    });
    expect(
      within(within(table).getByRole("row", { name: /Dec 9/ })).getByText(
        "$1.25",
      ),
    ).toBeDefined();
    await waitFor(() => {
      const option = getEChartsMockInstances().at(-1)?.options.at(-1);
      if (option === undefined) throw new Error("No daily chart option");
      const chart = option as UsageChartOption;
      const series = Array.isArray(chart.series)
        ? chart.series
        : [chart.series];
      expect(series[0]?.data).toEqual([null, 1.25, null]);
      expect(series[0]?.showSymbol).toBe(true);
    });
  });

  it("renders an isolated partial point on a dense 90-day SVG chart", async () => {
    const firstDay = Date.UTC(2026, 0, 1);
    fake.dailyCharges = {
      coverage: "partial",
      windowDays: 90,
      timezone: "UTC",
      fromAtMs: firstDay,
      toAtMs: firstDay + 90 * 86_400_000,
      days: [{ date: "2026-01-02", settledAmountMc: 1250 }],
    };
    mountUsage("sleeping", false, "task");
    await screen.findByTestId("usage-daily-chart");
    let option: UsageChartOption | undefined;
    await waitFor(() => {
      const captured = getEChartsMockInstances().at(-1)?.options.at(-1);
      if (captured === undefined) throw new Error("No daily chart option");
      option = captured as UsageChartOption;
      const series = Array.isArray(option.series)
        ? option.series
        : [option.series];
      expect(series[0]?.data).toHaveLength(90);
      expect(series[0]?.data?.[1]).toBe(1.25);
    });
    if (option === undefined) throw new Error("No daily chart option");
    const [echarts, charts, components, renderers] = await Promise.all([
      vi.importActual<typeof import("echarts/core")>("echarts/core"),
      vi.importActual<typeof import("echarts/charts")>("echarts/charts"),
      vi.importActual<typeof import("echarts/components")>(
        "echarts/components",
      ),
      vi.importActual<typeof import("echarts/renderers")>("echarts/renderers"),
    ]);
    echarts.use([
      charts.LineChart,
      components.GridComponent,
      components.TooltipComponent,
      renderers.SVGRenderer,
    ]);
    const chart = echarts.init(null, null, {
      renderer: "svg",
      ssr: true,
      width: 320,
      height: 200,
    });
    try {
      chart.setOption(option);
      expect(chart.renderToSVGString()).toContain("<svg");
      // ECharts keeps its series data accessor private in TypeScript but exposes it at runtime.
      const call = (
        target: object,
        methodName: string,
        args: readonly unknown[],
      ): unknown => {
        const method: unknown = Reflect.get(target, methodName);
        if (typeof method !== "function")
          throw new Error(`Missing ECharts ${methodName}`);
        const result: unknown = Reflect.apply(method, target, args);
        return result;
      };
      const model = call(chart, "getModel", []);
      if (typeof model !== "object" || model === null)
        throw new Error("Missing chart model");
      const series = call(model, "getSeriesByIndex", [0]);
      if (typeof series !== "object" || series === null)
        throw new Error("Missing chart series");
      const data = call(series, "getData", []);
      if (typeof data !== "object" || data === null)
        throw new Error("Missing series data");
      expect(call(data, "getItemGraphicEl", [0])).toBeUndefined();
      expect(call(data, "getItemGraphicEl", [1])).toBeDefined();
    } finally {
      chart.dispose();
    }
  });

  it("does not plot daily charges when reporting is unavailable", async () => {
    fake.dailyCharges = null;
    mountUsage("sleeping", false, "task");
    const heading = await screen.findByRole("heading", {
      name: "Daily sandbox cost",
    });
    const section = heading.parentElement;
    if (section === null) throw new Error("Missing daily cost section");
    expect(within(section).getByText("Unavailable")).toBeDefined();
    expect(within(section).queryByTestId("usage-daily-chart")).toBeNull();
  });

  it("withholds a malformed complete window exceeding the allowed local dates", async () => {
    fake.dailyCharges = {
      coverage: "complete",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: Date.UTC(2026, 11, 1),
      toAtMs: Date.UTC(2026, 11, 12),
      days: [{ date: "2026-12-01", settledAmountMc: 1250 }],
    };
    mountUsage("sleeping", false, "task");
    const heading = await screen.findByRole("heading", {
      name: "Daily sandbox cost",
    });
    const section = heading.parentElement;
    if (section === null) throw new Error("Missing daily cost section");
    expect(within(section).getByText("Unavailable")).toBeDefined();
    expect(within(section).queryByTestId("usage-daily-chart")).toBeNull();
  });

  it("withholds daily charges when the reporting endpoint cannot be represented as a date", async () => {
    fake.dailyCharges = {
      coverage: "complete",
      windowDays: 7,
      timezone: "UTC",
      fromAtMs: 8_640_000_000_000_002 - 86_400_000,
      toAtMs: 8_640_000_000_000_002,
      days: [],
    };
    mountUsage("sleeping", false, "task");
    const heading = await screen.findByRole("heading", {
      name: "Daily sandbox cost",
    });
    const section = heading.parentElement;
    if (section === null) throw new Error("Missing daily cost section");
    expect(within(section).getByText("Unavailable")).toBeDefined();
    expect(within(section).queryByTestId("usage-daily-chart")).toBeNull();
  });

  it("keeps millicredit precision in the selected sandbox cost", async () => {
    fake.cost = sandboxCostFixture({
      sandboxId: "sleeping",
      todayMillicredits: 12345,
      charged: {
        computeMillicredits: 12000,
        storageMillicredits: 345,
        sinceCreatedAt: 1,
      },
      currentRateMillicreditsPerHour: 12345,
    });
    mountUsage("sleeping", false, "task");
    expect(await screen.findByText(/Estimated today/)).toBeDefined();
    expect(screen.getByText(/Estimated today/).textContent).toContain(
      "$12.345",
    );
    expect(screen.getByText(/Charged since/).textContent).toContain("$12.345");
    expect(screen.getByText(/Current rate/).textContent).toContain("$12.345");
  });

  it("renders multi-day lifetime awake time in the selected sandbox", async () => {
    fake.lifetimeAwakeMinutes = 1776;
    mountUsage("sleeping", false, "task");
    await screen.findByText("Not running");
    expect(screen.getByText(/Total awake time/).textContent).toContain(
      "1d 5h 36m",
    );
  });

  it("keeps lifetime awake time visible when the separate cost read fails", async () => {
    fake.costError = true;
    mountUsage("sleeping", false, "task");
    expect(await screen.findByText("Cost unavailable.")).toBeDefined();
    expect(screen.getByText(/Total awake time/).textContent).toContain("3h 5m");
    expect(fake.streams).toHaveLength(0);
  });

  it("does not subscribe for a suspended sandbox", async () => {
    mountUsage("sleeping", false, "task");
    expect(await screen.findByText("Not running")).toBeDefined();
    expect(fake.streams).toHaveLength(0);
  });

  it("explains when the sandbox version cannot provide resources", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    act(() => fake.streams[0].options.callbacks.onScopeSupport("unsupported"));
    expect(
      screen.getByText(
        "This sandbox runs an older version of Traycer, so what is running on it can't be shown.",
      ),
    ).toBeDefined();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
  });

  it("reports an unanswered connection as unavailable after ten seconds", async () => {
    const binding = fake.bindings.get("host-a");
    if (binding === undefined) throw new Error("Missing host binding");
    fake.bindings.delete("host-a");
    mountUsage("a", false, "task");
    await screen.findByText("Running processes unavailable.");
    expect(fake.auth.getSandbox).toHaveBeenCalledWith("a");
    expect(fake.streams).toHaveLength(0);
    vi.useFakeTimers();
    fake.bindings.set("host-a", binding);
    act(() =>
      useSandboxUsageNavigation.setState({
        request: {
          epicId: "epic-1",
          sandboxId: "a",
          name: "Sandbox A",
          viewerId: "viewer-1",
        },
      }),
    );
    expect(fake.streams).toHaveLength(1);
    expect(screen.getByText("Loading running processes…")).toBeDefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(screen.getByText("Loading running processes…")).toBeDefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText("Running processes unavailable.")).toBeDefined();
    expect(screen.queryByText(/older version/)).toBeNull();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
  });

  it("does not claim no processes when access to the sandbox is denied", async () => {
    fake.auth.getSandbox.mockResolvedValue({ kind: "unauthorized" });
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.auth.getSandbox).toHaveBeenCalledWith("a"));
    expect(
      await screen.findByText("Sandbox information unavailable."),
    ).toBeDefined();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    expect(fake.streams).toHaveLength(0);
  });

  it("reports an unavailable host binding without opening a stream", async () => {
    fake.bindings.delete("host-a");
    mountUsage("a", false, "task");
    expect(
      await screen.findByText("Running processes unavailable."),
    ).toBeDefined();
    expect(screen.queryByText("No tracked processes.")).toBeNull();
    expect(fake.streams).toHaveLength(0);
  });
});

// The shared global stream and its readers once the window has been unseen for
// the resources grace.
describe("sandbox usage while the window's resources streams are suspended", () => {
  afterEach(() => {
    cleanup();
    resourcesRegistry.disposeAll();
    setDesktopWindowOnScreen(true);
  });

  function suspendResources(): void {
    act(() => {
      setDesktopWindowOnScreen(false);
      vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);
    });
  }

  function resumeResources(): void {
    act(() => setDesktopWindowOnScreen(true));
  }

  function guestFrame(cpuPercent: number): ResourcesProjectionPayload {
    return {
      ...emptyProjection,
      guest: {
        sampledAt: Date.now(),
        cpuPercent,
        memoryUsedBytes: 1024,
        memoryTotalBytes: 2048,
      },
    };
  }

  it("closes the panel's stream and keeps its rows until the resumed stream's snapshot", async () => {
    mountUsage("a", false, "task");
    await waitFor(() => expect(fake.streams).toHaveLength(1));
    const first = fake.streams[0];
    act(() =>
      first.options.callbacks.onSnapshot({
        ...emptyProjection,
        owners: [
          ownerRow("terminal", "terminal-1", {
            activeProcessName: "vitest",
          }),
        ],
      }),
    );
    expect(screen.getByText("vitest")).toBeDefined();
    vi.useFakeTimers();

    suspendResources();

    expect(first.close).toHaveBeenCalledTimes(1);
    expect(fake.streams).toHaveLength(1);
    expect(screen.getByText("vitest")).toBeDefined();

    resumeResources();

    expect(fake.streams).toHaveLength(2);
    const second = fake.streams[1];
    expect(second.setDemand).toHaveBeenLastCalledWith("interactive");
    act(() => second.options.callbacks.onConnectionStatus("open", null));
    expect(screen.getByText("vitest")).toBeDefined();
    act(() => second.options.callbacks.onSnapshot(emptyProjection));
    expect(screen.getByText("No tracked processes.")).toBeDefined();
    expect(screen.queryByText("vitest")).toBeNull();
  });

  it("keeps a row's guest reading through the suspend and the reopen, until the new stream's first one", () => {
    vi.useFakeTimers();
    render(
      <>
        <GlobalResourcesStreamMount interactive />
        <GuestReadout />
      </>,
    );
    expect(fake.streams).toHaveLength(1);
    const first = fake.streams[0];
    act(() => {
      first.options.callbacks.onConnectionStatus("open", null);
      first.options.callbacks.onSnapshot(guestFrame(25));
    });
    const readout = () => screen.getByTestId("guest-readout").textContent;
    expect(readout()).toBe("25");

    suspendResources();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(readout()).toBe("25");

    resumeResources();
    expect(fake.streams).toHaveLength(2);
    const second = fake.streams[1];
    expect(readout()).toBe("25");
    act(() => second.options.callbacks.onConnectionStatus("open", null));
    expect(readout()).toBe("25");
    // The host's first snapshot is taken before it hears the demand, so it
    // carries no guest reading.
    act(() => second.options.callbacks.onSnapshot(emptyProjection));
    expect(readout()).toBe("25");
    act(() => second.options.callbacks.onUpdate(guestFrame(40)));
    expect(readout()).toBe("40");
  });

  it("keeps a carried reading through a suspension longer than the reading's freshness bound, and drops it a minute after it was carried", () => {
    vi.useFakeTimers();
    render(
      <>
        <GlobalResourcesStreamMount interactive />
        <GuestReadout />
      </>,
    );
    const first = fake.streams[0];
    act(() => {
      first.options.callbacks.onConnectionStatus("open", null);
      first.options.callbacks.onSnapshot(guestFrame(25));
    });
    const readout = () => screen.getByTestId("guest-readout").textContent;
    expect(readout()).toBe("25");

    suspendResources();
    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    resumeResources();
    // The reader's clock re-samples as the window is seen, before the resumed
    // stream has opened to claim the reading.
    expect(readout()).toBe("25");
    const second = fake.streams[1];
    act(() => second.options.callbacks.onConnectionStatus("open", null));
    expect(readout()).toBe("25");
    act(() => second.options.callbacks.onSnapshot(emptyProjection));
    expect(readout()).toBe("25");

    // No fresh reading replaces it: it is aged from the resume, not the sample.
    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(readout()).toBe("25");
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(readout()).toBe("Unavailable");
  });

  it("stamps a kept reading that no stream takes back once, on the first return, so a later return does not extend it", () => {
    vi.useFakeTimers();
    const monitor = render(<GlobalResourcesStreamMount interactive />);
    render(<GuestReadout />);
    const first = fake.streams[0];
    act(() => {
      first.options.callbacks.onConnectionStatus("open", null);
      first.options.callbacks.onSnapshot(guestFrame(25));
    });
    const readout = () => screen.getByTestId("guest-readout").textContent;

    suspendResources();
    // No stream opens for the host again: its reading is kept with nothing
    // behind it.
    monitor.unmount();
    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    resumeResources();
    expect(fake.streams).toHaveLength(1);
    expect(readout()).toBe("25");

    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    suspendResources();
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    resumeResources();
    // 35 s after the first stamp, which the second return does not renew.
    expect(readout()).toBe("25");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(readout()).toBe("Unavailable");
  });
});

const openedStores: OpenedStoreForTest[] = [];

afterEach(() => {
  for (const handle of openedStores) handle.dispose();
  openedStores.length = 0;
});

function chatRow(id: string, overrides: Partial<ChatProjection>) {
  return {
    id,
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  } satisfies ChatProjection;
}

function openTaskStore(rows: readonly ChatProjection[]): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  openedStores.push(handle);
  handle.store.setState({
    chats: {
      allIds: rows.map((row) => row.id),
      byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    },
  });
  return handle;
}

function ownerRow(
  kind: ResourcesProjectionPayload["owners"][number]["owner"]["kind"],
  ownerId: string,
  overrides: Partial<ResourcesProjectionPayload["owners"][number]>,
): ResourcesProjectionPayload["owners"][number] {
  return ownerRowOfEpic("epic-1", kind, ownerId, overrides);
}

function ownerRowOfEpic(
  epicId: string,
  kind: ResourcesProjectionPayload["owners"][number]["owner"]["kind"],
  ownerId: string,
  overrides: Partial<ResourcesProjectionPayload["owners"][number]>,
): ResourcesProjectionPayload["owners"][number] {
  return {
    owner: { kind, hostId: "host-a", epicId, ownerId },
    sampledAt: 1,
    rootPids: [100],
    harnessId: null,
    managedCommand: null,
    activeProcessName: null,
    processCount: 1,
    cpuPercent: 1,
    rssBytes: null,
    pssBytes: null,
    privateBytes: null,
    processes: [],
    ...overrides,
  };
}

async function showOwner(
  owner: ResourcesProjectionPayload["owners"][number],
  store: OpenedStoreForTest,
): Promise<HTMLElement> {
  mountUsageInTask("a", false, "task", store);
  await waitFor(() => expect(fake.streams).toHaveLength(1));
  act(() =>
    fake.streams[0].options.callbacks.onSnapshot({
      ...emptyProjection,
      owners: [owner],
    }),
  );
  const section = screen
    .getByRole("heading", { name: "Your running processes" })
    .closest("section");
  if (section === null) throw new Error("Missing process section");
  return section;
}

/** The name and the kind line under it, as one string: "<name><kind>". */
function nameAndKind(section: HTMLElement, name: string): string | null {
  return within(section).getAllByText(name)[0].textContent;
}

describe("sandbox usage process owners that are chats", () => {
  const store = () =>
    openTaskStore([
      chatRow("bot-1", { title: "Release bot" }),
      chatRow("thread-1", { title: "Fix flake", chatKind: "thread" }),
      chatRow("agent-1", {
        title: "Runner",
        parentId: "bot-1",
        parentKind: "chat",
      }),
      chatRow("bot-2", {}),
      chatRow("thread-2", { chatKind: "thread" }),
      chatRow("agent-2", { parentId: "bot-1", parentKind: "chat" }),
    ]);

  it.each([
    ["bot-1", "Release bot", "Bot"],
    ["thread-1", "Fix flake", "Thread"],
    ["agent-1", "Runner", "Worker"],
  ])(
    "names the titled chat %s by its title and kind",
    async (id, title, kind) => {
      const section = await showOwner(ownerRow("chat", id, {}), store());
      expect(nameAndKind(section, title)).toBe(`${title}${kind}`);
    },
  );

  it.each([
    ["bot-2", "New bot", "Bot"],
    ["thread-2", "New thread", "Thread"],
    ["agent-2", "Worker", "Worker"],
  ])("names the untitled chat %s by its kind", async (id, name, kind) => {
    const section = await showOwner(ownerRow("chat", id, {}), store());
    expect(nameAndKind(section, name)).toBe(`${name}${kind}`);
  });

  it("keeps an untitled bot's active process name, with the Bot kind line", async () => {
    const section = await showOwner(
      ownerRow("chat", "bot-2", { activeProcessName: "vitest" }),
      store(),
    );
    expect(nameAndKind(section, "vitest")).toBe("vitestBot");
    expect(within(section).queryByText("New bot")).toBeNull();
  });

  it("reads Agent for a chat of another task, even if the store holds a top-level chat with that id", async () => {
    const section = await showOwner(
      ownerRowOfEpic("another-epic", "chat", "bot-1", {}),
      store(),
    );
    expect(nameAndKind(section, "Agent")).toBe("AgentAgent");
    expect(within(section).queryByText("Release bot")).toBeNull();
    expect(within(section).queryByText("Bot")).toBeNull();
    expect(within(section).queryByText("New bot")).toBeNull();
  });

  it("reads Agent for a chat the task holds no row for", async () => {
    const section = await showOwner(ownerRow("chat", "missing", {}), store());
    expect(nameAndKind(section, "Agent")).toBe("AgentAgent");
  });

  it("reads Agent for a terminal agent, even if the store holds a top-level chat with that id", async () => {
    const section = await showOwner(
      ownerRow("terminal-agent", "bot-2", {}),
      store(),
    );
    expect(nameAndKind(section, "Agent")).toBe("AgentAgent");
    expect(within(section).queryByText("New bot")).toBeNull();
  });

  it("leaves managed-command and terminal owners unchanged", async () => {
    const task = store();
    const command = await showOwner(
      ownerRow("managed-command", "bot-2", {
        managedCommand: {
          commandId: "bot-2",
          monitoring: true,
          description: "Run checks",
          createdByAgentId: "agent-1",
        },
      }),
      task,
    );
    expect(nameAndKind(command, "Run checks")).toBe("Run checksCommand");
    cleanup();
    fake.streams.length = 0;
    const terminal = await showOwner(
      ownerRow("terminal", "bot-2", { activeProcessName: "Shell" }),
      task,
    );
    expect(nameAndKind(terminal, "Shell")).toBe("ShellTerminal");
  });
});
