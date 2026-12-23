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
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { EpicUsageDialog } from "@/components/epic-canvas/panels/epic-usage-dialog";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxUsageNavigation } from "@/stores/sandboxes/sandbox-usage-navigation";

const fake = vi.hoisted(() => ({ getSandbox: vi.fn() }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: { getSandbox: fake.getSandbox } }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatHasCloudAuthorization: () => true,
  useCloudChatViewerId: () => "user-fixture-1",
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: [sandbox] },
    isError: false,
    isFetching: false,
  }),
  useSandboxReadsEnabled: () => true,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-cost-query", () => ({
  useSandboxCost: () => ({ data: null, isError: false }),
}));
vi.mock(
  "@/hooks/usage-analytics/use-usage-summary-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/usage-analytics/use-usage-summary-query")
    >()),
    useUsageSummaryForClient: () => ({
      data: undefined,
      error: null,
      isLoading: false,
      isError: false,
    }),
  }),
);
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

const sandbox = sandboxSummaryFixture({
  id: "sandbox-a",
  hostId: "host-a",
  displayName: "Alpha",
  state: "suspended",
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useSandboxUsageNavigation.setState({ request: null });
  fake.getSandbox.mockReset();
});

function UsageSurface(props: { readonly client: HostClient<HostRpcRegistry> }) {
  const request = useSandboxUsageNavigation((state) => state.request);
  return (
    <EpicUsageDialog
      epicId="epic-1"
      client={props.client}
      open
      onOpenChange={() => undefined}
      chatTitles={null}
      selectedSandboxId={request?.sandboxId ?? null}
      onSandboxOverview={() =>
        useSandboxUsageNavigation.setState({ request: null })
      }
    />
  );
}

it("holds one real task-host query across overview, selected detail and return", async () => {
  const user = userEvent.setup();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-fixture-1", username: "viewer" },
  });
  fake.getSandbox.mockResolvedValue({ kind: "ok", sandbox });
  const hostCalls = vi.fn(() => ({
    hosts: [
      {
        hostId: "host-a",
        label: "Alpha",
        principal: { kind: "user" as const, id: "user-fixture-1" },
        reach: "same_principal" as const,
        sandboxEnd: null,
      },
    ],
  }));
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-task-hosts",
      handlers: {
        "epic.listTaskHosts": hostCalls,
        "host.usage.sandboxSummary": () => ({
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "partial",
          sandboxes: [],
        }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const observerEvents: {
    readonly type: "observerAdded" | "observerRemoved";
    readonly observer: object;
  }[] = [];
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    const queryKey: unknown = event.query.queryKey;
    if (!Array.isArray(queryKey)) return;
    if (
      (event.type === "observerAdded" || event.type === "observerRemoved") &&
      hostQueryKeys.matchesMethodOnAnyHost(queryKey, "epic.listTaskHosts")
    ) {
      observerEvents.push({ type: event.type, observer: event.observer });
    }
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionHostClientContext value={client}>
        <UsageSurface client={client} />
      </EpicSessionHostClientContext>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(hostCalls).toHaveBeenCalledTimes(1));
  const queries = queryClient.getQueryCache().findAll({
    predicate: (query) =>
      hostQueryKeys.matchesMethodOnAnyHost(
        query.queryKey,
        "epic.listTaskHosts",
      ),
  });
  expect(queries).toHaveLength(1);
  const taskHostsQuery = queries[0];
  expect(taskHostsQuery.getObserversCount()).toBe(1);
  expect(observerEvents).toHaveLength(1);
  const originalObserver = observerEvents[0]?.observer;
  expect(originalObserver).toBeDefined();
  const sandboxes = await screen.findByRole("button", {
    name: /^Sandboxes$/,
  });
  await waitFor(() => expect(sandboxes.hasAttribute("disabled")).toBe(false));
  await user.click(sandboxes);
  expect(await screen.findByRole("heading", { name: "Alpha" })).toBeDefined();
  const dailyHeading = screen.getByRole("heading", {
    name: "Daily sandbox cost",
  });
  const dailySection = dailyHeading.parentElement;
  if (dailySection === null) throw new Error("missing daily sandbox cost");
  expect(within(dailySection).getByText("Unavailable")).toBeDefined();
  expect(
    within(dailySection).getByText("Sandbox charges are still catching up."),
  ).toBeDefined();
  expect(taskHostsQuery.getObserversCount()).toBe(1);
  expect(observerEvents).toEqual([
    { type: "observerAdded", observer: originalObserver },
  ]);
  expect(hostCalls).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: /^Overview$/ }));
  expect(taskHostsQuery.getObserversCount()).toBe(1);
  expect(observerEvents).toEqual([
    { type: "observerAdded", observer: originalObserver },
  ]);
  expect(hostCalls).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(taskHostsQuery.getObserversCount()).toBe(0);
  expect(observerEvents).toEqual([
    { type: "observerAdded", observer: originalObserver },
    { type: "observerRemoved", observer: originalObserver },
  ]);
  unsubscribe();
  queryClient.clear();
});

it.each(["authorized", "denied"] as const)(
  "reports loading through real pending membership and handles %s result",
  async (outcome) => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-fixture-1", username: "viewer" },
    });
    const membership =
      Promise.withResolvers<
        ResponseOfMethod<HostRpcRegistry, "epic.listTaskHosts">
      >();
    const report =
      Promise.withResolvers<
        ResponseOfMethod<HostRpcRegistry, "host.usage.sandboxSummary">
      >();
    const hostCalls = vi.fn(() => membership.promise);
    const reportCalls = vi.fn(() => report.promise);
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-membership",
        handlers: {
          "epic.listTaskHosts": hostCalls,
          "host.usage.sandboxSummary": reportCalls,
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionHostClientContext value={client}>
          <UsageSurface client={client} />
        </EpicSessionHostClientContext>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(hostCalls).toHaveBeenCalledTimes(1));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
    expect(reportCalls).not.toHaveBeenCalled();
    if (outcome === "denied") {
      await act(async () => {
        membership.reject(
          new HostRpcError({
            code: "FORBIDDEN",
            message: "Access denied",
            requestId: "req-membership",
            method: "epic.listTaskHosts",
            fatalDetails: null,
          }),
        );
        await membership.promise.catch(() => undefined);
      });
      expect(
        await screen.findByText("Sandbox usage unavailable."),
      ).toBeDefined();
      expect(screen.queryByText("Loading sandbox usage…")).toBeNull();
      expect(reportCalls).not.toHaveBeenCalled();
    } else {
      await act(async () => {
        membership.resolve({
          hosts: [
            {
              hostId: "host-a",
              label: "Alpha",
              principal: { kind: "user", id: "user-fixture-1" },
              reach: "same_principal",
              sandboxEnd: null,
            },
          ],
        });
        await membership.promise;
      });
      await waitFor(() => expect(reportCalls).toHaveBeenCalledTimes(1));
      expect(
        screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
      ).not.toBeNull();
      expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
      await act(async () => {
        report.resolve({
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [],
        });
        await report.promise;
      });
      await waitFor(() =>
        expect(screen.queryByText("Loading sandbox usage…")).toBeNull(),
      );
    }
    queryClient.clear();
  },
);

it("stops showing membership loading if the RPC endpoint disappears while the read is held", async () => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-fixture-1", username: "viewer" },
  });
  let endpointAvailable = true;
  const listeners = new Set<() => void>();
  const findHost = (hostId: string) => {
    if (hostId !== mockLocalHostEntry.hostId) return null;
    return endpointAvailable
      ? mockLocalHostEntry
      : { ...mockLocalHostEntry, websocketUrl: null };
  };
  installHostConnectionRegistrySource({
    directory: {
      findById: findHost,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return {
          dispose: () => {
            listeners.delete(listener);
          },
        };
      },
    },
    leases: null,
  });
  onTestFinished(() => resetHostConnectionRegistryForTest());
  const membership =
    Promise.withResolvers<
      ResponseOfMethod<HostRpcRegistry, "epic.listTaskHosts">
    >();
  const hostCalls = vi.fn(() => membership.promise);
  const reportCalls = vi.fn(() => ({
    window: { fromAtMs: 0, toAtMs: 1 },
    coverage: "complete" as const,
    sandboxes: [],
  }));
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: findHost,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-membership",
      handlers: {
        "epic.listTaskHosts": hostCalls,
        "host.usage.sandboxSummary": reportCalls,
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionHostClientContext value={client}>
        <UsageSurface client={client} />
      </EpicSessionHostClientContext>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(hostCalls).toHaveBeenCalledTimes(1));
  expect(
    screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
  ).not.toBeNull();
  act(() => {
    endpointAvailable = false;
    for (const listener of listeners) listener();
  });
  expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
  expect(screen.queryByText("Loading sandbox usage…")).toBeNull();
  expect(reportCalls).not.toHaveBeenCalled();
  await act(async () => {
    membership.resolve({
      hosts: [
        {
          hostId: "host-a",
          label: "Alpha",
          principal: { kind: "user", id: "user-fixture-1" },
          reach: "same_principal",
          sandboxEnd: null,
        },
      ],
    });
    await membership.promise;
  });
  expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
  expect(reportCalls).not.toHaveBeenCalled();
  queryClient.clear();
});
