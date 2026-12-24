import { setMobileApp } from "@/lib/mobile-app";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  QueryClient,
  QueryObserver,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  createHostRpcTierPlan,
  NO_SERVING_PEER_DECISION,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  HostTransportFailureError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsageSummaryPanel } from "@/components/usage-analytics/usage-summary-panel";
import {
  ENVIRONMENTS,
  PERSONAL_ID,
  TEAM_ID,
  hostBucket,
  response,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { buildUsageOwnerOptions } from "@/lib/usage-analytics/usage-owner-scope";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const retryMocks = vi.hoisted(() => ({
  redial: vi.fn<(hostId: string) => void>(),
}));
vi.mock("@/lib/host/session-connectivity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/session-connectivity")>()),
  redialHostForRetry: retryMocks.redial,
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: fixtureAccountSandboxRows },
    isSuccess: !fixtureAccountSandboxListError,
    isError: fixtureAccountSandboxListError,
  }),
}));

type ModelUsageResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type SandboxRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
type SandboxResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;

function destroyedSandboxReport(amountMc: number): SandboxResponse {
  return {
    window: { fromAtMs: 0, toAtMs: 1 },
    coverage: "complete",
    sandboxes: [
      {
        sandboxId: "destroyed-sandbox",
        settledAmountMc: amountMc,
        awakeMinutes: 35,
        suspendedMinutes: 8,
        lifetimeAwakeMinutes: 900,
        days: [],
      },
    ],
  };
}

type ResourceRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxResources"
>;
type ResourceResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxResources"
>;
const emptyResource = { avg: [], peak: [], sandboxes: [] };
const resourceAnswer: ResourceResponse = {
  coverage: "complete",
  grain: "hour",
  at: [],
  settledThroughMs: 0,
  asleep: [],
  running: [],
  cpuUsed: emptyResource,
  cpuGiven: emptyResource,
  memoryUsed: emptyResource,
  memoryGiven: emptyResource,
  diskUsed: emptyResource,
  diskGiven: emptyResource,
  keptAsleep: emptyResource,
  diskRead: emptyResource,
  diskWrite: emptyResource,
  diskActivityMeasured: false,
  sandboxes: [],
};
const EMPTY_REPORT_CASES: {
  readonly label: string;
  readonly report: SandboxResponse | null;
  readonly failed: boolean;
  readonly expected: "empty" | "unavailable" | "catching-up";
}[] = [
  {
    label: "a complete empty report",
    report: {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    },
    failed: false,
    expected: "empty",
  },
  {
    label: "unavailable report coverage",
    report: {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "unavailable",
      sandboxes: [],
    },
    failed: false,
    expected: "unavailable",
  },
  {
    label: "partial report coverage with no report rows",
    report: {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "partial",
      sandboxes: [],
    },
    failed: false,
    expected: "catching-up",
  },
  {
    label: "a denied report request",
    report: null,
    failed: true,
    expected: "unavailable",
  },
];
let resourceRequests: ResourceRequest[] = [];
let resourceReply: (request: ResourceRequest) => ResourceResponse = () =>
  resourceAnswer;
let fixtureStaleTime = 0;
let fixtureCurrentHostId = mockLocalHostEntry.hostId;
let fixtureInitialSandboxFailure: HostRpcError | null = null;
let fixtureInitialSandboxReply: SandboxResponse | null = null;
let fixtureAccountSandboxListError = false;
let fixtureAccountSandboxRows = [
  sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
  sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
];
let fixtureTarget: "computer" | "pool" = "computer";
function requiredPoolEntry() {
  const entry = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (entry === null) throw new Error("pool fixture must build");
  return entry;
}

const poolEntry = requiredPoolEntry();

beforeEach(() => {
  resourceRequests = [];
  resourceReply = () => resourceAnswer;
  fixtureStaleTime = 0;
  fixtureCurrentHostId = mockLocalHostEntry.hostId;
  fixtureInitialSandboxFailure = null;
  fixtureInitialSandboxReply = null;
  fixtureAccountSandboxListError = false;
  fixtureAccountSandboxRows = [
    sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
  ];
  fixtureTarget = "computer";
  retryMocks.redial.mockReset();
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-fixture-1", username: "viewer-a" },
  });
});
afterEach(() => {
  setMobileApp(false);
  vi.restoreAllMocks();
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

function renderPanel(plane: "local-only" | null): {
  readonly sandboxRequests: SandboxRequest[];
  readonly spine: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly setModelReply: (
    reply: () => ModelUsageResponse | Promise<ModelUsageResponse>,
  ) => void;
  readonly setSandboxReply: (
    reply: (
      request: SandboxRequest,
    ) => SandboxResponse | Promise<SandboxResponse>,
  ) => void;
} {
  const sandboxRequests: SandboxRequest[] = [];
  const targetEntry = fixtureTarget === "pool" ? poolEntry : mockLocalHostEntry;
  let modelReply: () => ModelUsageResponse | Promise<ModelUsageResponse> = () =>
    response({
      servedBy: plane === null ? "cloud" : "local",
      hostBuckets: [hostBucket("host-a", 3), hostBucket("host-b", 1)],
    });
  let sandboxReply: (
    request: SandboxRequest,
  ) => SandboxResponse | Promise<SandboxResponse> = () =>
    fixtureInitialSandboxReply ?? {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 1250,
          awakeMinutes: 35,
          suspendedMinutes: 8,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {
      "host.usage.summary": () => modelReply(),
      "host.usage.sandboxResources": (request) => {
        resourceRequests.push(request);
        return resourceReply(request);
      },
      "host.usage.sandboxSummary": (request) => {
        sandboxRequests.push(request);
        if (fixtureInitialSandboxFailure !== null)
          return Promise.reject(fixtureInitialSandboxFailure);
        return sandboxReply(request);
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => {
      if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
      return hostId === POOL_HOST_ID ? poolEntry : null;
    },
    ...(fixtureTarget === "pool"
      ? {
          routing: {
            plan: createHostRpcTierPlan(poolEntry),
            selectedHostId: () => null,
            serving: () => NO_SERVING_PEER_DECISION,
          },
        }
      : {}),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(targetEntry);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: fixtureStaleTime },
      mutations: { retry: false },
    },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  render(
    <UsageSummaryPanel
      client={client}
      hostNames={new Map()}
      currentHostId={fixtureCurrentHostId}
      plane={plane}
      ownerControl={{
        kind: "picker",
        options: buildUsageOwnerOptions(ENVIRONMENTS, false),
        defaultOwner: { kind: "environment", environmentId: PERSONAL_ID },
      }}
    />,
    { wrapper },
  );
  return {
    sandboxRequests,
    spine,
    messenger,
    queryClient,
    setModelReply: (reply) => {
      modelReply = reply;
    },
    setSandboxReply: (reply) => {
      sandboxReply = reply;
    },
  };
}

describe("account sandbox usage scope", () => {
  it("reads resources even when the sandbox cost summary fails", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    fixtureInitialSandboxFailure = new HostRpcError({
      code: "RPC_ERROR",
      message: "Unavailable",
      requestId: "cost",
      method: "host.usage.sandboxSummary",
      fatalDetails: null,
    });
    renderPanel(null);
    await waitFor(() => expect(resourceRequests.length).toBe(1));
    expect(
      await screen.findByRole("heading", { name: "Sandbox resources" }),
    ).toBeDefined();
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
  });
  it("does not mount or request resources in installed mobile", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setMobileApp(true);
    renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    expect(
      screen.queryByRole("heading", { name: "Sandbox resources" }),
    ).toBeNull();
    expect(resourceRequests).toHaveLength(0);
  });
  it("drops a pick that is absent from the new calendar window", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    resourceReply = (request) => ({
      ...resourceAnswer,
      sandboxes:
        request.toAtMs - request.fromAtMs > 15 * 86_400_000
          ? [{ sandboxId: "sandbox-a", label: "Alpha" }]
          : [],
    });
    const user = userEvent.setup();
    renderPanel(null);
    await waitFor(() => expect(resourceRequests.length).toBe(1));
    await user.click(screen.getByRole("combobox", { name: "Sandbox" }));
    await user.click(await screen.findByRole("option", { name: "Alpha" }));
    await waitFor(() =>
      expect(
        resourceRequests.some((request) => request.scope.kind === "sandbox"),
      ).toBe(true),
    );
    const before = resourceRequests.length;
    await user.click(screen.getByTestId("usage-window-7"));
    await waitFor(() =>
      expect(resourceRequests.length).toBeGreaterThan(before),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Sandbox" }).textContent,
      ).toContain("All sandboxes"),
    );
    expect(
      resourceRequests
        .slice(before)
        .every((request) => request.scope.kind === "owner"),
    ).toBe(true);
  });

  it.each(EMPTY_REPORT_CASES)(
    "shows $expected for $label when the live account list is empty",
    async ({ report, failed, expected }) => {
      fixtureAccountSandboxRows = [];
      if (failed) {
        fixtureInitialSandboxFailure = new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        });
      }
      fixtureInitialSandboxReply = report;
      renderPanel(null);

      const visibleStatusByCase = {
        empty: "No sandbox usage in this period.",
        unavailable: "Sandbox usage unavailable.",
        "catching-up": "Sandbox charges are still catching up.",
      };
      const visibleStatus = visibleStatusByCase[expected];
      const status = await screen.findByText(visibleStatus);
      const sandboxSection = status.closest("section");
      if (sandboxSection === null) throw new Error("missing sandbox summary");
      if (expected !== "empty") {
        expect(
          within(sandboxSection).queryByText(
            "No sandbox usage in this period.",
          ),
        ).toBeNull();
      }
      if (expected === "unavailable") {
        expect(
          screen.queryByRole("button", { name: "Retry sandbox usage" }),
        ).toBeNull();
      }
      if (expected === "empty") {
        expect(
          within(sandboxSection).queryByText("Sandbox usage unavailable."),
        ).toBeNull();
        expect(within(sandboxSection).queryByRole("table")).toBeNull();
      }
      expect(within(sandboxSection).queryByText("$0.00")).toBeNull();
    },
  );

  it("keeps an absent destroyed sandbox report row and its amount", async () => {
    fixtureAccountSandboxRows = [];
    fixtureTarget = "pool";
    recordNegotiatedHostMethods(POOL_HOST_ID, [
      "host.usage.summary",
      "host.usage.sandboxSummary",
    ]);
    fixtureInitialSandboxReply = destroyedSandboxReport(750);
    const user = userEvent.setup();
    const { sandboxRequests, messenger, setSandboxReply } = renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $0.75" });
    expect(sandboxRequests.at(-1)).toMatchObject({
      owner: { kind: "environment", environmentId: PERSONAL_ID },
    });
    fixtureInitialSandboxReply = null;
    setSandboxReply(() => destroyedSandboxReport(1250));
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        owner: { kind: "environment", environmentId: TEAM_ID },
      }),
    );
    expect(
      messenger.calls
        .filter((call) => call.method === "host.usage.sandboxSummary")
        .at(-1)?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);

    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $0.75" }),
    ).toBeNull();
    const sandboxSection = heading.closest("section");
    if (sandboxSection === null) throw new Error("missing sandbox summary");
    const reportRow = within(sandboxSection).getByRole("row", {
      name: /Unavailable/,
    });
    expect(within(reportRow).getByText("$1.25")).toBeDefined();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("keeps an empty account unavailable on a pool without sandbox usage support", async () => {
    fixtureAccountSandboxRows = [];
    fixtureTarget = "pool";
    recordNegotiatedHostMethods(POOL_HOST_ID, ["host.usage.summary"]);
    const { messenger, queryClient } = renderPanel(null);

    await screen.findByText("Sandbox usage unavailable.");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(
      messenger.calls.some(
        (call) => call.method === "host.usage.sandboxSummary",
      ),
    ).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    expect(screen.queryByText("No sandbox usage in this period.")).toBeNull();

    const sandboxQueries = queryClient.getQueryCache().findAll({
      predicate: (entry) =>
        hostQueryKeys.matchesMethodOnAnyHost(
          entry.queryKey,
          "host.usage.sandboxSummary",
        ),
    });
    expect(sandboxQueries).toHaveLength(1);
    const sandboxQuery = sandboxQueries[0];
    expect(sandboxQuery.isDisabled()).toBe(true);
    expect(sandboxQuery.state.fetchFailureCount).toBe(0);
  });

  it("keeps unreadable coverage unavailable while the account list has a sandbox", async () => {
    fixtureInitialSandboxReply = {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "unavailable",
      sandboxes: [],
    };
    const { sandboxRequests, queryClient } = renderPanel(null);

    await waitFor(() => expect(sandboxRequests).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const sandboxSection = heading.closest("section");
    if (sandboxSection === null) throw new Error("missing sandbox summary");
    expect(
      within(sandboxSection).getByText("Sandbox usage unavailable."),
    ).toBeDefined();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("uses cached sandbox names after the account list refresh fails", async () => {
    fixtureAccountSandboxListError = true;
    fixtureInitialSandboxReply = {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 1250,
          awakeMinutes: 35,
          suspendedMinutes: 8,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    };
    renderPanel(null);

    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    const sandboxSection = heading.closest("section");
    if (sandboxSection === null) throw new Error("missing sandbox summary");
    expect(
      within(sandboxSection).getByRole("row", { name: /Alpha/ }),
    ).toBeDefined();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("does not treat cached empty rows as proof of emptiness after list refresh fails", async () => {
    fixtureAccountSandboxListError = true;
    fixtureAccountSandboxRows = [];
    fixtureInitialSandboxFailure = new HostRpcError({
      code: "FORBIDDEN",
      message: "Access denied",
      requestId: "sandbox-read",
      method: "host.usage.sandboxSummary",
      fatalDetails: null,
    });
    const { sandboxRequests, queryClient } = renderPanel(null);

    await waitFor(() => expect(sandboxRequests).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const sandboxSection = heading.closest("section");
    if (sandboxSection === null) throw new Error("missing sandbox summary");
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("shows an empty complete report even while the account list has sandboxes", async () => {
    fixtureInitialSandboxReply = {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    };
    renderPanel(null);

    await screen.findByText("No sandbox usage in this period.");
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const sandboxSection = heading.closest("section");
    if (sandboxSection === null) throw new Error("missing sandbox summary");
    expect(
      within(sandboxSection).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(within(sandboxSection).queryByRole("table")).toBeNull();
  });

  it("withholds the previous viewer's cached sandbox summary across sign-out and identity change", async () => {
    const { sandboxRequests, spine, queryClient, setSandboxReply } =
      renderPanel(null);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    const beforeSignOut = sandboxRequests.length;
    act(() => {
      spine.setRequestContext(null);
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    await act(() => queryClient.invalidateQueries());
    expect(sandboxRequests).toHaveLength(beforeSignOut);

    const pending = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => pending.promise);
    act(() => {
      spine.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-2",
          identity: {
            userId: "viewer-b",
            username: "viewer-b",
            providerHandle: null,
          },
        }),
      );
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "viewer-b", username: "viewer-b" },
      });
    });
    await waitFor(() =>
      expect(sandboxRequests.length).toBeGreaterThan(beforeSignOut),
    );
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [],
      });
      await pending.promise;
    });
    await screen.findByText("No sandbox usage in this period.");
    const emptyHeading = await screen.findByRole("heading", {
      name: "Sandboxes",
    });
    const emptySection = emptyHeading.closest("section");
    if (emptySection === null) throw new Error("missing sandbox summary");
    expect(
      within(emptySection).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(within(emptySection).queryByRole("table")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("never combines one viewer's model usage with another viewer's sandbox charges", async () => {
    const { spine, setModelReply, setSandboxReply } = renderPanel(null);
    expect(await screen.findByText("$5.25*")).toBeDefined();
    const pendingModel = Promise.withResolvers<ModelUsageResponse>();
    setModelReply(() => pendingModel.promise);
    setSandboxReply(() => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 7750,
          awakeMinutes: 1,
          suspendedMinutes: 0,
          lifetimeAwakeMinutes: 1,
          days: [],
        },
      ],
    }));
    act(() => {
      spine.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-2",
          identity: {
            userId: "viewer-b",
            username: "viewer-b",
            providerHandle: null,
          },
        }),
      );
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "viewer-b", username: "viewer-b" },
      });
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $7.75" }),
    ).toBeDefined();
    expect(screen.getByText("Total unavailable")).toBeDefined();
    expect(screen.queryByText("$11.75*")).toBeNull();
    expect(screen.queryByText("$5.25*")).toBeNull();
    await act(async () => {
      pendingModel.resolve(
        response({ servedBy: "cloud", hostBuckets: [hostBucket("host-a", 9)] }),
      );
      await pendingModel.promise;
    });
    expect(await screen.findByText("$16.75*")).toBeDefined();
  });

  it("shows available sandbox charges while the report is catching up without inventing unknown zeros", async () => {
    const { queryClient, setSandboxReply } = renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    const known = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const unknown = {
      sandboxId: "sandbox-b",
      settledAmountMc: null,
      awakeMinutes: null,
      suspendedMinutes: null,
      lifetimeAwakeMinutes: null,
      days: [],
    };
    setSandboxReply(() => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "partial",
      sandboxes: [known, unknown],
    }));
    await act(() => queryClient.invalidateQueries());
    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    expect(within(summary).getByText("$5.25*")).toBeDefined();
    expect(
      within(summary).getByText(/model usage if billed at full API rate/),
    ).toBeDefined();
    const beta = within(summary).getByRole("row", { name: /Beta/ });
    expect(within(beta).getAllByText("Unavailable")).toHaveLength(3);
    expect(beta.textContent).not.toContain("$0.00");

    setSandboxReply(() => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "partial",
      sandboxes: [unknown],
    }));
    await act(() => queryClient.invalidateQueries());
    expect(await within(summary).findByText("Total unavailable")).toBeDefined();
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    const unknownRow = within(summary).getByRole("row", { name: /Beta/ });
    expect(within(unknownRow).getAllByText("Unavailable")).toHaveLength(3);
    expect(unknownRow.textContent).not.toContain("$0.00");

    setSandboxReply(() => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "partial",
      sandboxes: [],
    }));
    await act(() => queryClient.invalidateQueries());
    expect(
      await within(summary).findByRole("heading", {
        name: "Sandboxes · Unavailable",
      }),
    ).toBeDefined();
    expect(within(summary).getByText("Total unavailable")).toBeDefined();
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
  });

  it.each(["unpriced", "partial", "absent"] as const)(
    "does not combine available sandbox amounts with %s model coverage",
    async (kind) => {
      const { queryClient, setModelReply, setSandboxReply } = renderPanel(null);
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
      const model = response({
        servedBy: "cloud",
        hostBuckets: [hostBucket("host-a", 4)],
      });
      setModelReply(() => ({
        ...model,
        coverage: {
          ...model.coverage,
          unpricedFactCount: kind === "unpriced" ? 1 : 0,
        },
        summary: {
          ...model.summary,
          usageCompletenessBreakdown: {
            measured: kind === "unpriced" ? 1 : 0,
            partial: kind === "partial" ? 1 : 0,
            absent: kind === "absent" ? 1 : 0,
          },
        },
      }));
      setSandboxReply(() => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "partial",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }));
      await act(() => queryClient.invalidateQueries());
      const heading = await screen.findByRole("heading", {
        name: "Sandboxes · $1.25",
      });
      const summary = heading.closest("section");
      if (summary === null) throw new Error("missing sandbox summary");
      expect(within(summary).getByText("Total unavailable")).toBeDefined();
      expect(
        within(summary).getByText("Sandbox charges are still catching up."),
      ).toBeDefined();
    },
  );

  it("retries a transient account sandbox-report failure without replacing model usage", async () => {
    const user = userEvent.setup();
    const { queryClient, sandboxRequests, setSandboxReply } = renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    setSandboxReply(() =>
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Sandbox usage is unavailable",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );
    await act(() => queryClient.invalidateQueries());
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    expect(screen.getByTestId("usage-cost-figure")).toBeDefined();
    const requestsBeforeRetry = sandboxRequests.length;
    const pending = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => pending.promise);
    await user.click(
      screen.getByRole("button", { name: "Retry sandbox usage" }),
    );
    await waitFor(() =>
      expect(sandboxRequests).toHaveLength(requestsBeforeRetry + 1),
    );
    const retry = screen.getByRole("button", { name: "Retry sandbox usage" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(retryMocks.redial).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 2500,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $2.50" }),
    ).toBeDefined();
    expect(screen.getByTestId("usage-cost-figure")).toBeDefined();

    setSandboxReply(() =>
      Promise.reject(
        new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );
    await act(() => queryClient.invalidateQueries());
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    expect(retryMocks.redial).not.toHaveBeenCalled();
  });

  it("draws one Retry when usage fails, and it asks for the sandbox usage again", async () => {
    const user = userEvent.setup();
    const { queryClient, sandboxRequests, setModelReply, setSandboxReply } =
      renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    setModelReply(() => Promise.reject(new Error("usage is down")));
    setSandboxReply(() =>
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Unavailable",
          requestId: "cost",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );
    await act(() => queryClient.resetQueries());
    await screen.findByText("Sandbox usage unavailable.");
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getAllByRole("button", { name: /^Retry/ })).toEqual([retry]);
    const asked = sandboxRequests.length;

    await user.click(retry);

    await waitFor(() => expect(sandboxRequests.length).toBeGreaterThan(asked));
  });

  it("draws one Retry when both sandbox reads fail, and it asks for both again", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const user = userEvent.setup();
    const failure = (method: string): HostRpcError =>
      new HostRpcError({
        code: "RPC_ERROR",
        // The one message the cost report offers a Retry for.
        message: "Sandbox usage is unavailable",
        requestId: "both",
        method,
        fatalDetails: null,
      });
    fixtureInitialSandboxFailure = failure("host.usage.sandboxSummary");
    resourceReply = () => {
      throw failure("host.usage.sandboxResources");
    };
    const { sandboxRequests } = renderPanel(null);
    await screen.findByText("Sandbox usage unavailable.");
    await screen.findByText("Couldn't load CPU, memory or disk usage.");
    const retries = screen.getAllByRole("button", { name: /^Retry/ });
    expect(retries).toHaveLength(1);
    const asked = [sandboxRequests.length, resourceRequests.length];

    process.stdout.write(
      `BTN ${String(retries[0].getAttribute("aria-label"))} ${String(retries[0].hasAttribute("disabled"))} ${retries[0].textContent} ${asked.join()}\n`,
    );
    await user.click(retries[0]);

    await waitFor(() => {
      expect(sandboxRequests.length).toBeGreaterThan(asked[0]);
      expect(resourceRequests.length).toBeGreaterThan(asked[1]);
    });
  });

  it("leaves a sandbox report outside the panel alone on the page's Retry", async () => {
    const user = userEvent.setup();
    const { queryClient, setModelReply } = renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    const outside = vi.fn(() => Promise.resolve(null));
    const unsubscribe = new QueryObserver(queryClient, {
      queryKey: ["elsewhere", "host.usage.sandboxSummary"],
      queryFn: outside,
    }).subscribe(() => undefined);
    setModelReply(() => Promise.reject(new Error("usage is down")));
    await act(() =>
      queryClient.resetQueries({
        predicate: ({ queryKey }) => queryKey[0] !== "elsewhere",
      }),
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    const asked = outside.mock.calls.length;

    await user.click(retry);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(outside).toHaveBeenCalledTimes(asked);
    unsubscribe();
  });

  it("keeps cold-failure Retry busy and mounted until the held retry succeeds", async () => {
    fixtureInitialSandboxFailure = new HostRpcError({
      code: "RPC_ERROR",
      message: "Sandbox usage is unavailable",
      requestId: "sandbox-read",
      method: "host.usage.sandboxSummary",
      fatalDetails: null,
    });
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    await screen.findByText("Sandbox usage unavailable.");
    const retry = await screen.findByRole("button", {
      name: "Retry sandbox usage",
    });
    const before = sandboxRequests.length;
    const pending = Promise.withResolvers<SandboxResponse>();
    fixtureInitialSandboxFailure = null;
    setSandboxReply(() => pending.promise);
    await user.click(retry);
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));
    expect(screen.getByRole("button", { name: "Retry sandbox usage" })).toBe(
      retry,
    );
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 2500,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $2.50" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
  });

  it("does not carry a pending cold retry into another payer's report", async () => {
    fixtureInitialSandboxFailure = new HostRpcError({
      code: "RPC_ERROR",
      message: "Sandbox usage is unavailable",
      requestId: "sandbox-read",
      method: "host.usage.sandboxSummary",
      fatalDetails: null,
    });
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    await screen.findByText("Sandbox usage unavailable.");
    const retry = await screen.findByRole("button", {
      name: "Retry sandbox usage",
    });
    const oldReport = Promise.withResolvers<SandboxResponse>();
    const teamReport = Promise.withResolvers<SandboxResponse>();
    fixtureInitialSandboxFailure = null;
    setSandboxReply((request) =>
      request.owner?.kind === "environment" &&
      request.owner.environmentId === TEAM_ID
        ? teamReport.promise
        : oldReport.promise,
    );
    const before = sandboxRequests.length;
    await user.click(retry);
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));
    expect(retry.getAttribute("aria-busy")).toBe("true");
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        owner: { kind: "environment", environmentId: TEAM_ID },
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    await act(async () => {
      teamReport.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 2500,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await teamReport.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $2.50" }),
    ).toBeDefined();
    await act(async () => {
      oldReport.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 99000,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await oldReport.promise;
    });
    expect(
      screen.getByRole("heading", { name: "Sandboxes · $2.50" }),
    ).toBeDefined();
    expect(screen.queryByText("$99.00")).toBeNull();
  });

  it("redials the requester's host after transport refusal before retrying sandbox reporting", async () => {
    fixtureCurrentHostId = "different-ui-host";
    const user = userEvent.setup();
    const { queryClient, sandboxRequests, setSandboxReply } = renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    setSandboxReply(() =>
      Promise.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "connection interrupted",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );
    await act(() => queryClient.invalidateQueries());
    await screen.findByText("Sandbox usage unavailable.");
    const pending = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => pending.promise);
    const before = sandboxRequests.length;
    await user.click(
      screen.getByRole("button", { name: "Retry sandbox usage" }),
    );
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));
    expect(retryMocks.redial).toHaveBeenCalledExactlyOnceWith(
      mockLocalHostEntry.hostId,
    );
    const retry = screen.getByRole("button", { name: "Retry sandbox usage" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [],
      });
      await pending.promise;
    });
  });

  it("retains the QueryClient default stale time for account sandbox reporting", async () => {
    fixtureStaleTime = 60_000;
    const { queryClient } = renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    const query = queryClient
      .getQueryCache()
      .findAll({
        predicate: (entry) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            entry.queryKey,
            "host.usage.sandboxSummary",
          ),
      })
      .at(0);
    if (query === undefined) throw new Error("missing sandbox usage query");
    expect(query.options).toHaveProperty("staleTime", 60_000);
  });

  it("reads the selected payer and window, then withholds the all-host total for a host filter", async () => {
    const user = userEvent.setup();
    const { sandboxRequests, queryClient } = renderPanel(null);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    expect(sandboxRequests.at(-1)).toMatchObject({
      epicId: null,
      owner: { kind: "environment", environmentId: PERSONAL_ID },
      windowDays: 30,
    });
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await user.click(screen.getByTestId("usage-window-7"));
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        epicId: null,
        owner: { kind: "environment", environmentId: TEAM_ID },
        windowDays: 7,
      }),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(
      screen.getByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    fixtureAccountSandboxRows = [];
    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    await screen.findByText("Sandbox usage unavailable.");
    const heading = screen.getByRole("heading", { name: "Sandboxes" });
    const sandboxSection = heading.closest("section");
    if (sandboxSection === null) throw new Error("missing sandbox summary");
    expect(
      within(sandboxSection).getByText("Sandbox usage unavailable."),
    ).toBeDefined();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("keeps the signed-in team's all-computer sandbox summary loading until typed refusal settles", async () => {
    const user = userEvent.setup();
    const { sandboxRequests, queryClient, setSandboxReply } = renderPanel(null);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    expect(
      screen.getByRole("combobox", { name: "All computers" }),
    ).toBeDefined();

    const heldSummary = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => heldSummary.promise);
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        epicId: null,
        owner: { kind: "environment", environmentId: TEAM_ID },
        windowDays: 30,
      }),
    );
    const duringFetch = {
      loading: screen.queryByText("Loading sandbox usage…") !== null,
      unavailable: screen.queryByText("Sandbox usage unavailable.") !== null,
    };

    await act(async () => {
      heldSummary.reject(
        new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      );
      await heldSummary.promise.catch(() => undefined);
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    expect(screen.queryByText("Loading sandbox usage…")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    expect(duringFetch).toEqual({ loading: true, unavailable: false });
  });

  it("does not query or display an all-host sandbox total on the local-only plane", async () => {
    const { sandboxRequests } = renderPanel("local-only");
    await screen.findByTestId("usage-cost-figure");
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(sandboxRequests).toEqual([]);
  });
});
