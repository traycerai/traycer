// A failed read of the host's worktree list: the computer never answering
// shows the away notice, anything it answered keeps the list's own error line.
// The scope the notice names is the REAL `useHostScope`; only the host lists it
// reads, the host's reachability and the host client are stood in.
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
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { serveComputer } from "@/lib/host/test-support/serving-computer";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useWorktreeCleanupViewStore } from "@/stores/settings/worktree-cleanup-view-store";
import { runFixture } from "./worktree-cleanup-run-fixture";

const client = vi.hoisted(
  (): {
    current: unknown;
    byHostId: Record<string, unknown>;
    hostIds: string[];
    activeHostId: string | null;
    personalMembershipHostIds: string[];
    listsFailed: boolean;
    listsNoHost: boolean;
    statuses: Map<string, object>;
    bindings: Map<string, object>;
  } => ({
    current: null,
    byHostId: {},
    hostIds: [],
    activeHostId: null,
    personalMembershipHostIds: [],
    listsFailed: false,
    listsNoHost: false,
    statuses: new Map(),
    bindings: new Map(),
  }),
);

vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return { useAddressableHostId: () => entry.hostId };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => client.current,
  // No runtime is mounted: the scope carries the client, so the panel's
  // re-provide of the host runtime is empty.
  useHostBinding: () => null,
}));
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => ({ status: "reachable", hostLabel: "Studio Mac" }),
}));
// The host lists the scope reads: one listed, reachable computer.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  const { remoteEntry: fixtureRemoteEntry } =
    await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures");
  const remoteEntry = (hostId: string, sandbox: null) => {
    const entry = fixtureRemoteEntry(hostId, sandbox);
    return {
      ...entry,
      version: "2.0.0",
      remoteStatus: { ...entry.remoteStatus, appVersion: "2.0.0" },
    };
  };
  const hostNames: Record<string, string> = {
    [entry.hostId]: "Studio Mac",
    "host-a": "Host A",
  };
  return {
    useHostOptions: () => {
      let hostIds =
        client.hostIds.length === 0 ? [entry.hostId] : client.hostIds;
      if (client.listsNoHost) hostIds = [];
      return hostOptionsFixture({
        listsFailed: client.listsFailed,
        hosts: hostIds.map((hostId) =>
          hostScopeOptionFixture({
            hostId,
            name: hostNames[hostId] ?? "Host X",
            isLocalMachine: hostId === entry.hostId,
            isActive: hostId === (client.activeHostId ?? entry.hostId),
            entry: hostId === entry.hostId ? entry : remoteEntry(hostId, null),
          }),
        ),
      });
    },
  };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: { readonly hostId: string } | null) =>
    target === null ? null : (client.byHostId[target.hostId] ?? null),
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => {
    const membership = () => ({
      hosts: client.personalMembershipHostIds.map((hostId) => ({
        hostId,
        name: hostId === "host-a" ? "Host A" : "Host X",
      })),
      state: "ready" as const,
      thisComputerUnread: false,
      readFailed: false,
      collisions: [],
      retry: () => undefined,
      // What the picker asks at the moment of a press.
      unreadListedHostId: null,
      isMemberAtDispatch: (hostId: string) =>
        client.personalMembershipHostIds.includes(hostId),
      isUnreachableListedAtDispatch: () => false,
    });
    return {
      useHostsRunningPersonal: () => ({
        hosts: client.personalMembershipHostIds.map((hostId) => ({
          hostId,
          name: hostId === "host-a" ? "Host A" : "Host X",
        })),
        state: "ready" as const,
        thisComputerUnread: false,
        readFailed: false,
        collisions: [],
        retry: () => undefined,
      }),
      useHostsRunningConfiguration: membership,
      useHostsRunningConfigurationRead: () => ({
        membership: membership(),
        refusalCount: 0,
      }),
    };
  },
);
vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  () => ({
    useEnvironmentStatusModel: () => ({
      picker: { localRows: [], defaultPick: { kind: "personal" as const } },
      statuses: client.statuses,
    }),
  }),
);
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => false,
  useHostEnvironmentBindings: () => ({
    byHostId: client.bindings,
    accountByHostId: new Map(),
    ownSettingsHostIds: [],
    failedHostIds: [],
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/components/settings/panels/worktrees-enrichment", () => ({
  useRevalidateStaleWorktreeActivity: () => {},
  useWorktreeActivityEnrichment: () => ({
    enrichedByPath: new Map(),
    erroredPaths: new Set(),
    seededPaths: new Set(),
    reportVisiblePaths: () => {},
    prepareEnrichmentRefresh: () => () => {},
    enriching: false,
  }),
}));
vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => () => ({
    wsStreamClient: {},
    close: () => {},
  }),
}));
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ currentUserId: null, tasks: [] }),
}));

import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { WorktreesSettingsPanel } from "@/components/settings/panels/worktrees-settings-panel";
import { listingQueryKeyFor } from "@/components/settings/panels/worktrees-listing-query";

const REFUSAL_LINE = "The host refused the read.";
const AWAY_TITLE = "Can't reach Studio Mac from here";

type ReadAnswer = "transport" | "refusal" | "answered";

function transportFailure(): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: false,
    code: "RPC_ERROR",
    message: "The relay did not answer.",
    requestId: "req-away",
    method: "worktree.listAllForHost",
    fatalDetails: null,
  });
}

function refusal(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: REFUSAL_LINE,
    requestId: "req-refused",
    method: "worktree.listAllForHost",
    fatalDetails: null,
  });
}

interface Page {
  readonly queryClient: QueryClient;
  readonly answer: { current: ReadAnswer };
}

function renderPage(first: ReadAnswer): Page {
  const answer = { current: first };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-worktrees",
    handlers: {
      "worktree.listAllForHost": () => {
        if (answer.current === "transport") {
          return Promise.reject(transportFailure());
        }
        if (answer.current === "refusal") return Promise.reject(refusal());
        return Promise.resolve({ worktrees: [], nextCursor: null });
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger,
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  client.current = spine.createRequester(mockLocalHostEntry);
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <WorktreesSettingsPanel />
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return { queryClient, answer };
}

beforeEach(() => {
  window.localStorage.clear();
  client.byHostId = {};
  client.hostIds = [];
  client.activeHostId = null;
  client.personalMembershipHostIds = [];
  client.listsFailed = false;
  client.listsNoHost = false;
  client.statuses = new Map();
  client.bindings = new Map();
  serveComputer(mockLocalHostEntry.hostId);
  // A Local pick lists the one computer as the scope's host without a cloud
  // membership read.
  useSettingsEnvironmentPickStore.setState({
    pick: {
      kind: "local",
      hostId: mockLocalHostEntry.hostId,
      hostName: "Studio Mac",
    },
  });
});

afterEach(() => {
  cleanup();
  client.current = null;
  client.byHostId = {};
  client.hostIds = [];
  client.activeHostId = null;
  client.personalMembershipHostIds = [];
  window.localStorage.clear();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSettingsHostScopeStore.getState().reset();
  useWorktreeCleanupViewStore.setState({
    view: "settings",
    focusedRunId: null,
  });
});

describe("<WorktreesSettingsPanel /> a failed read of the host's list", () => {
  it("shows the away notice, not the list's own line, when the computer never answered", async () => {
    renderPage("transport");

    const notice = await screen.findByTestId("host-scope-unreachable");
    expect(notice.textContent).toContain(AWAY_TITLE);
    expect(screen.queryByText(REFUSAL_LINE)).toBeNull();
    expect(screen.queryByText("The relay did not answer.")).toBeNull();
  });

  it("keeps the list's own line when the computer answered with a refusal", async () => {
    renderPage("refusal");

    expect(await screen.findByText(REFUSAL_LINE)).toBeTruthy();
    expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
    expect(screen.queryByText(/Can't reach/)).toBeNull();
  });

  it("shows the list and drops the notice once the computer answers again", async () => {
    const page = renderPage("transport");
    await screen.findByTestId("host-scope-unreachable");

    page.answer.current = "answered";
    await act(async () => {
      await page.queryClient.invalidateQueries({
        queryKey: listingQueryKeyFor(mockLocalHostEntry.hostId),
      });
    });

    expect(
      await screen.findByText("No worktrees created on this host."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
    });
  });
});

/** The host scope as the Hosts page reads it (`HostsPage` calls this hook). */
function HostsScopeProbe(): ReactNode {
  return <span data-testid="hosts-page-scope">{useHostScope().hostId}</span>;
}

/** Two personal computers, Settings on A, each counting its list reads. */
function renderTwoComputers(
  hostIds: readonly string[],
  beforeRender: () => void,
): {
  readonly listCalls: Map<string, number>;
  readonly rerender: () => void;
} {
  const listCalls = new Map<string, number>();
  const clientFor = (hostId: string): HostClient<HostRpcRegistry> => {
    const entry = { ...mockLocalHostEntry, hostId, version: "2.0.0" };
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `req-${hostId}`,
        handlers: {
          "worktree.listAllForHost": () => {
            listCalls.set(hostId, (listCalls.get(hostId) ?? 0) + 1);
            return { worktrees: [], nextCursor: null };
          },
          "worktree.listAutoCleanupRuns": () => ({
            runs: [
              runFixture({ runId: `${hostId}-newest` }),
              runFixture({ runId: `${hostId}-named` }),
            ],
            nextCursor: null,
          }),
          "worktree.getAutoCleanupRun": () => ({ run: null, targets: [] }),
        },
      }),
      findHostById: (candidate) => (candidate === hostId ? entry : null),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    return spine.createRequester(entry);
  };
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const clientA = clientFor("host-a");
  const clientX = clientFor("host-x");
  client.hostIds = [...hostIds];
  client.activeHostId = "host-a";
  serveComputer("host-a");
  client.personalMembershipHostIds = [...hostIds];
  client.byHostId = { "host-a": clientA, "host-x": clientX };
  client.current = clientA;
  useSettingsEnvironmentPickStore.setState({
    pick: PERSONAL_PICK,
    defaultPick: PERSONAL_PICK,
  });
  useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
    hostId: "host-a",
    name: "Host A",
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const tree = (): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <WorktreesSettingsPanel />
          <HostsScopeProbe />
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  beforeRender();
  const view = render(tree());
  return { listCalls, rerender: () => view.rerender(tree()) };
}

describe("<WorktreesSettingsPanel /> shared scope actions", () => {
  it("sends refresh to X after the shared scope moves from A to X", async () => {
    const { listCalls } = renderTwoComputers(
      ["host-a", "host-x"],
      () => undefined,
    );
    await waitFor(() => expect(listCalls.get("host-a")).toBe(1));

    act(() =>
      useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
        hostId: "host-x",
        name: "Host X",
      }),
    );
    await waitFor(() => expect(listCalls.get("host-x")).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Refresh worktrees" }));

    await waitFor(() => expect(listCalls.get("host-x")).toBe(2));
    expect(listCalls.get("host-a")).toBe(1);
  });
});

describe("<WorktreesSettingsPanel /> host picker", () => {
  it("re-points this page and the Hosts page's scope when another host is picked", async () => {
    const { listCalls } = renderTwoComputers(
      ["host-a", "host-x"],
      () => undefined,
    );
    await waitFor(() => expect(listCalls.get("host-a")).toBe(1));
    expect(screen.getByTestId("hosts-page-scope").textContent).toBe("host-a");
    expect(listCalls.has("host-x")).toBe(false);

    const picker = screen.getByTestId("worktrees-host-picker");
    fireEvent.click(within(picker).getByTestId("settings-host-switcher"));
    fireEvent.click(
      await screen.findByTestId("settings-host-switcher-option-host-x"),
    );

    await waitFor(() => expect(listCalls.get("host-x")).toBe(1));
    expect(
      screen.getByRole("button", { name: /^Settings host: Host X/ }),
    ).toBeTruthy();
    expect(screen.getByTestId("hosts-page-scope").textContent).toBe("host-x");
  });

  it("draws no picker while there is no other host to choose", async () => {
    const { listCalls } = renderTwoComputers(["host-a"], () => undefined);
    await waitFor(() => expect(listCalls.get("host-a")).toBe(1));

    expect(screen.queryByTestId("worktrees-host-picker")).toBeNull();
    expect(
      screen.getByText("Worktrees Traycer created on Host A."),
    ).toBeTruthy();
  });

  it("draws the picker for one host when a host list failed, so its menu can retry", async () => {
    client.listsFailed = true;
    const { listCalls } = renderTwoComputers(["host-a"], () => undefined);
    await waitFor(() => expect(listCalls.get("host-a")).toBe(1));

    const picker = screen.getByTestId("worktrees-host-picker");
    fireEvent.click(within(picker).getByTestId("settings-host-switcher"));
    expect(
      await screen.findByTestId("settings-host-switcher-retry-lists"),
    ).toBeTruthy();
  });

  function chooseVanishedHost(): void {
    act(() =>
      useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
        hostId: "host-gone",
        name: "Old laptop",
      }),
    );
  }

  it("draws the picker when the chosen host vanished and another can be chosen", async () => {
    renderTwoComputers(["host-a"], () => undefined);
    chooseVanishedHost();

    expect(await screen.findByTestId("host-scope-vanished")).toBeTruthy();
    expect(screen.getByTestId("worktrees-host-picker")).toBeTruthy();
  });

  it("draws no picker when the chosen host vanished and there is no other", async () => {
    client.listsNoHost = true;
    renderTwoComputers([], () => undefined);
    chooseVanishedHost();

    expect(await screen.findByTestId("host-scope-vanished")).toBeTruthy();
    expect(screen.queryByTestId("worktrees-host-picker")).toBeNull();
  });
});

describe("<WorktreesSettingsPanel /> a cleanup notification for a named host", () => {
  it("opens the named run once the pending host entry completes", async () => {
    const view = renderTwoComputers(["host-a", "host-x"], () => {
      useWorktreeCleanupViewStore.getState().openHistory("host-x-named");
      useSettingsHostScopeStore.getState().requestHost("host-x");
    });
    expect(screen.queryByText("Automatic cleanup history")).toBeNull();

    // The host answers its status and names its environment.
    client.statuses = new Map([["host-x", {}]]);
    client.bindings = new Map([["host-x", { explicit: false }]]);
    act(() => view.rerender());

    await waitFor(() =>
      expect(screen.getAllByTestId("worktree-cleanup-run")).toHaveLength(2),
    );
    expect(
      screen.getByRole("button", { name: /^Settings host: Host X/ }),
    ).toBeTruthy();
    const rows = screen.getAllByTestId("worktree-cleanup-run");
    expect(rows.map((row) => row.getAttribute("data-run-id"))).toEqual([
      "host-x-newest",
      "host-x-named",
    ]);
    const expandedRuns = rows
      .filter(
        (row) => within(row).queryByRole("button", { expanded: true }) !== null,
      )
      .map((row) => row.getAttribute("data-run-id"));
    expect(expandedRuns).toEqual(["host-x-named"]);
  });
});
