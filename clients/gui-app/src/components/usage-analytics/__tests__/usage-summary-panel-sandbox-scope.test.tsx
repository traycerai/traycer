import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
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

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: {
      sandboxes: [
        sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
        sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
      ],
    },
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

let fixtureStaleTime = 0;

beforeEach(() => {
  fixtureStaleTime = 0;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-fixture-1", username: "viewer-a" },
  });
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

function renderPanel(plane: "local-only" | null): {
  readonly sandboxRequests: SandboxRequest[];
  readonly spine: HostClient<HostRpcRegistry>;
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
  let modelReply: () => ModelUsageResponse | Promise<ModelUsageResponse> = () =>
    response({
      servedBy: plane === null ? "cloud" : "local",
      hostBuckets: [hostBucket("host-a", 3), hostBucket("host-b", 1)],
    });
  let sandboxReply: (
    request: SandboxRequest,
  ) => SandboxResponse | Promise<SandboxResponse> = () => ({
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
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request-1",
      handlers: {
        "host.usage.summary": () => modelReply(),
        "host.usage.sandboxSummary": (request) => {
          sandboxRequests.push(request);
          return sandboxReply(request);
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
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
      currentHostId={mockLocalHostEntry.hostId}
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
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $0.00" }),
    ).toBeDefined();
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

  it("labels a model estimate plus known partial sandbox charges without inventing unknown zeros", async () => {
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
      name: "Sandboxes · $1.25 known (partial)",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("Known subtotal · $5.25* (partial)"),
    ).toBeDefined();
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
    expect(within(summary).queryByText(/Known subtotal/)).toBeNull();
    const unknownRow = within(summary).getByRole("row", { name: /Beta/ });
    expect(within(unknownRow).getAllByText("Unavailable")).toHaveLength(3);
    expect(unknownRow.textContent).not.toContain("$0.00");
  });

  it.each(["unpriced", "partial", "absent"] as const)(
    "does not combine a known sandbox subtotal with %s model coverage",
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
        name: "Sandboxes · $1.25 known (partial)",
      });
      const summary = heading.closest("section");
      if (summary === null) throw new Error("missing sandbox summary");
      expect(within(summary).getByText("Total unavailable")).toBeDefined();
      expect(within(summary).queryByText(/Known subtotal/)).toBeNull();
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
    const { sandboxRequests } = renderPanel(null);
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
    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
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
