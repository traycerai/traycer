import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  HostSandboxResourcesRequest,
  HostSandboxResourcesResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useSandboxResourcesQuery } from "@/hooks/sandboxes/use-sandbox-resources-query";

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer",
  useCloudChatHasCloudAuthorization: () => true,
}));
vi.mock("@/lib/host/cloud-verdict-preflight", () => ({
  cloudVerdictPreflight: () => () => {},
}));
const empty = { avg: [], peak: [], sandboxes: [] };
const answer: HostSandboxResourcesResponse = {
  coverage: "not-offered",
  grain: "minute",
  at: [],
  settledThroughMs: 0,
  asleep: [],
  cpuUsed: empty,
  cpuGiven: empty,
  memoryUsed: empty,
  memoryGiven: empty,
  diskUsed: empty,
  diskGiven: empty,
  keptAsleep: empty,
  diskRead: empty,
  diskWrite: empty,
  diskActivityMeasured: false,
  sandboxes: [],
};
let focused = true;
let visible: DocumentVisibilityState = "visible";
let originalVisibility: PropertyDescriptor | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
  focused = true;
  visible = "visible";
  originalVisibility = Object.getOwnPropertyDescriptor(
    document,
    "visibilityState",
  );
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visible,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalVisibility === undefined)
    Reflect.deleteProperty(document, "visibilityState");
  else Object.defineProperty(document, "visibilityState", originalVisibility);
  vi.useRealTimers();
});

function fixture(
  handler: Mock<
    (
      request: HostSandboxResourcesRequest,
    ) => Promise<HostSandboxResourcesResponse>
  >,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "resource-query-test",
    handlers: { "host.usage.sandboxResources": handler },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) =>
      id === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  const requester = client.createRequester(mockLocalHostEntry);
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { requester, wrapper, queryClient };
}
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function settle(handler: Mock, count: number): Promise<void> {
  await act(async () => {
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(count), {
      interval: 10,
      timeout: 1000,
    });
  });
}

describe("sandbox resource refresh", () => {
  it("counts failures and waits five minutes despite visibility and focus changes", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(answer);
    const { requester, wrapper } = fixture(handler);
    renderHook(
      () =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "sandbox", sandboxId: "sandbox" },
          window: { kind: "hours", hours: 24 },
          timezone: "UTC",
          enabled: true,
        }),
      { wrapper },
    );
    await settle(handler, 1);
    await advance(60_000);
    act(() => {
      visible = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      visible = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      focused = false;
      window.dispatchEvent(new Event("blur"));
      focused = true;
      window.dispatchEvent(new Event("focus"));
    });
    await advance(239_000);
    expect(handler).toHaveBeenCalledTimes(1);
    await advance(1_000);
    await settle(handler, 2);
    act(() => {
      focused = false;
      window.dispatchEvent(new Event("blur"));
    });
    await advance(600_000);
    expect(handler).toHaveBeenCalledTimes(2);
    act(() => {
      focused = true;
      window.dispatchEvent(new Event("focus"));
    });
    await advance(0);
    await settle(handler, 3);
  });
  it("does not let cache invalidation bypass the cadence or foreground gate", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, queryClient } = fixture(handler);
    renderHook(
      () =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "sandbox", sandboxId: "sandbox" },
          window: { kind: "hours", hours: 24 },
          timezone: "UTC",
          enabled: true,
        }),
      { wrapper },
    );
    await settle(handler, 1);
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    expect(handler).toHaveBeenCalledTimes(1);
    act(() => {
      focused = false;
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await advance(600_000);
    expect(handler).toHaveBeenCalledTimes(1);
    act(() => {
      focused = true;
      window.dispatchEvent(new Event("focus"));
    });
    await advance(0);
    await settle(handler, 2);
  });
  it("does not refresh a hidden window even if it reports focus", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper } = fixture(handler);
    renderHook(
      () =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "sandbox", sandboxId: "sandbox" },
          window: { kind: "hours", hours: 24 },
          timezone: "UTC",
          enabled: true,
        }),
      { wrapper },
    );
    await settle(handler, 1);
    act(() => {
      visible = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(600_000);
    expect(handler).toHaveBeenCalledTimes(1);
    act(() => {
      visible = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(0);
    await settle(handler, 2);
  });
  it("resets the automatic deadline after a range change", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper } = fixture(handler);
    const result = renderHook(
      ({ hours }) =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "sandbox", sandboxId: "sandbox" },
          window: { kind: "hours", hours },
          timezone: "UTC",
          enabled: true,
        }),
      { wrapper, initialProps: { hours: 24 } },
    );
    await settle(handler, 1);
    await advance(299_000);
    result.rerender({ hours: 168 });
    await settle(handler, 2);
    await advance(1_000);
    expect(handler).toHaveBeenCalledTimes(2);
    await advance(299_000);
    await settle(handler, 3);
  });
  it("measures the next automatic refresh from a manual retry", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper } = fixture(handler);
    const view = renderHook(
      () =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "sandbox", sandboxId: "sandbox" },
          window: { kind: "hours", hours: 24 },
          timezone: "UTC",
          enabled: true,
        }),
      { wrapper },
    );
    await settle(handler, 1);
    await advance(299_000);
    await act(async () => {
      await view.result.current.refetch();
    });
    await settle(handler, 2);
    await advance(1_000);
    expect(handler).toHaveBeenCalledTimes(2);
    await advance(299_000);
    await settle(handler, 3);
  });
  it("advances calendar bounds while retaining a known response during refresh", async () => {
    let finish: ((response: HostSandboxResourcesResponse) => void) | undefined;
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValueOnce(answer)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const { requester, wrapper } = fixture(handler);
    const result = renderHook(
      () =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "owner", owner: { kind: "mine" } },
          window: { kind: "calendar", days: 7 },
          timezone: "UTC",
          enabled: true,
        }),
      { wrapper },
    );
    await settle(handler, 1);
    const first = handler.mock.calls[0][0];
    expect(first.fromAtMs).toBe(Date.parse("2026-12-06T00:00:00Z"));
    await advance(300_000);
    await settle(handler, 2);
    expect(
      handler.mock.calls[1][0].toAtMs - first.toAtMs,
    ).toBeGreaterThanOrEqual(300_000);
    expect(handler.mock.calls[1][0].fromAtMs).toBe(first.fromAtMs);
    expect(result.result.current.data?.coverage).toBe("not-offered");
    const resolve = finish;
    if (resolve === undefined) throw new Error("Expected in-flight request");
    act(() => {
      resolve(answer);
    });
  });
});
