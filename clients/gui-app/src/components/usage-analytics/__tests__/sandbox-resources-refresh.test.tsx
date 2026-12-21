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
  running: [],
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
    defaultOptions: { queries: { retry: false, gcTime: 300_000 } },
  });
  const started = Array.from({ length: 8 }, () =>
    Promise.withResolvers<void>(),
  );
  let dispatches = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "resource-query-test",
    handlers: {
      "host.usage.sandboxResources": (request) => {
        const result = handler(request);
        started[dispatches].resolve();
        dispatches += 1;
        return result;
      },
    },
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
  const settle = async (count: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await started[count - 1].promise;
    });
  };
  return { requester, wrapper, queryClient, settle };
}
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

type ResourceWindow =
  | { readonly kind: "hours"; readonly hours: number }
  | { readonly kind: "calendar"; readonly days: number };

async function firstRequest(input: {
  readonly window: ResourceWindow;
  readonly timezone: string;
  readonly now: string;
}): Promise<HostSandboxResourcesRequest> {
  vi.setSystemTime(new Date(input.now));
  const handler = vi
    .fn<
      (
        request: HostSandboxResourcesRequest,
      ) => Promise<HostSandboxResourcesResponse>
    >()
    .mockResolvedValue(answer);
  const { requester, wrapper, settle } = fixture(handler);
  renderHook(
    () =>
      useSandboxResourcesQuery({
        client: requester,
        scope: { kind: "owner", owner: { kind: "mine" } },
        window: input.window,
        timezone: input.timezone,
        enabled: true,
      }),
    { wrapper },
  );
  await settle(1);
  const call = handler.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected a resource request");
  return call[0];
}

describe("sandbox resource refresh", () => {
  it("uses Sydney midnight when the runner zone is west of UTC", async () => {
    const request = await firstRequest({
      window: { kind: "calendar", days: 1 },
      timezone: "Australia/Sydney",
      now: "2025-04-12T13:58:00Z",
    });
    expect(request.timezone).toBe("Australia/Sydney");
    expect(request.fromAtMs).toBe(Date.parse("2025-04-11T14:00:00Z"));
  });
  it("uses Los Angeles midnight when the runner zone is east of UTC", async () => {
    const request = await firstRequest({
      window: { kind: "calendar", days: 1 },
      timezone: "America/Los_Angeles",
      now: "2026-12-12T07:45:00Z",
    });
    expect(request.timezone).toBe("America/Los_Angeles");
    expect(request.fromAtMs).toBe(Date.parse("2026-12-11T08:00:00Z"));
  });
  it("uses local midnight six calendar days back across spring-forward", async () => {
    const request = await firstRequest({
      window: { kind: "calendar", days: 7 },
      timezone: "America/New_York",
      now: "2026-03-10T12:00:00Z",
    });
    const start = Date.parse("2026-03-04T05:00:00Z");
    expect(request.timezone).toBe("America/New_York");
    expect(request.fromAtMs).toBe(start);
    expect(request.fromAtMs).not.toBe(
      Date.parse("2026-03-10T12:00:00Z") - 6 * 86_400_000,
    );
  });
  it("keeps the query timezone paired with the calendar start at the five-minute tick", async () => {
    vi.setSystemTime(new Date("2025-04-12T13:58:00Z"));
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, settle } = fixture(handler);
    renderHook(
      () =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "owner", owner: { kind: "mine" } },
          window: { kind: "calendar", days: 7 },
          timezone: "Australia/Sydney",
          enabled: true,
        }),
      { wrapper },
    );
    await settle(1);
    expect(handler.mock.calls[0]?.[0]).toMatchObject({
      timezone: "Australia/Sydney",
      fromAtMs: Date.parse("2025-04-05T13:00:00Z"),
    });
    await advance(300_000);
    await settle(2);
    expect(handler.mock.calls[1]?.[0]).toMatchObject({
      timezone: "Australia/Sydney",
      fromAtMs: Date.parse("2025-04-06T14:00:00Z"),
    });
  });
  it("keeps hours windows as rolling durations", async () => {
    const now = Date.parse("2026-12-12T12:00:00Z");
    const request = await firstRequest({
      window: { kind: "hours", hours: 36 },
      timezone: "Asia/Beirut",
      now: "2026-12-12T12:00:00Z",
    });
    expect(request.timezone).toBe("Asia/Beirut");
    expect(request.fromAtMs).toBe(now - 36 * 3_600_000);
    expect(request.toAtMs).toBe(now);
  });
  it.each([
    ["America/Los_Angeles", "2026-12-12T12:00:00Z", "2026-12-06T08:00:00Z"],
    ["Australia/Sydney", "2025-04-12T12:00:00Z", "2025-04-05T13:00:00Z"],
    ["Asia/Beirut", "2025-04-05T12:00:00Z", "2025-03-29T22:00:00Z"],
  ])("starts the calendar window in %s", async (zone, now, start) => {
    vi.setSystemTime(new Date(now));
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, settle } = fixture(handler);
    renderHook(
      () =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "owner", owner: { kind: "mine" } },
          window: { kind: "calendar", days: 7 },
          timezone: zone,
          enabled: true,
        }),
      { wrapper },
    );
    await settle(1);
    expect(handler.mock.calls[0][0]).toMatchObject({
      timezone: zone,
      fromAtMs: Date.parse(start),
    });
  });
  it("counts failures and waits five minutes despite visibility and focus changes", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(answer);
    const { requester, wrapper, settle } = fixture(handler);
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
    await settle(1);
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
    await settle(2);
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
    await settle(3);
  });
  it("does not let cache invalidation bypass the cadence or foreground gate", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, queryClient, settle } = fixture(handler);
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
    await settle(1);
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
    await settle(2);
  });
  it("does not refresh a hidden window even if it reports focus", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, settle } = fixture(handler);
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
    await settle(1);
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
    await settle(2);
  });
  it("resets the automatic deadline after a range change", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, settle } = fixture(handler);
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
    await settle(1);
    await advance(299_000);
    result.rerender({ hours: 168 });
    await settle(2);
    await advance(1_000);
    expect(handler).toHaveBeenCalledTimes(2);
    await advance(299_000);
    await settle(3);
  });
  it("loads a new calendar range immediately and preserves the prior range’s refresh deadline", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, settle } = fixture(handler);
    const result = renderHook(
      ({ days }) =>
        useSandboxResourcesQuery({
          client: requester,
          scope: { kind: "owner", owner: { kind: "mine" } },
          window: { kind: "calendar", days },
          timezone: "UTC",
          enabled: true,
        }),
      { wrapper, initialProps: { days: 30 } },
    );
    await settle(1);
    expect(handler.mock.calls[0]?.[0]).toMatchObject({
      timezone: "UTC",
      fromAtMs: Date.parse("2026-11-13T00:00:00Z"),
    });

    await advance(60_000);
    result.rerender({ days: 7 });
    await advance(0);
    expect(handler.mock.calls[1]?.[0]).toMatchObject({
      timezone: "UTC",
      fromAtMs: Date.parse("2026-12-06T00:00:00Z"),
    });

    await advance(239_000);
    result.rerender({ days: 30 });
    await advance(0);
    expect(handler).toHaveBeenCalledTimes(2);
    await advance(1_000);
    await settle(3);
    expect(handler.mock.calls[2]?.[0]).toMatchObject({
      timezone: "UTC",
      fromAtMs: Date.parse("2026-11-13T00:00:00Z"),
    });
  });

  it("retains the last attempt after unmount cancels an in-flight refresh", async () => {
    const held = Promise.withResolvers<HostSandboxResourcesResponse>();
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValueOnce(answer)
      .mockImplementationOnce(() => held.promise)
      .mockResolvedValue(answer);
    const { requester, wrapper, queryClient, settle } = fixture(handler);
    const useResource = () =>
      useSandboxResourcesQuery({
        client: requester,
        scope: { kind: "sandbox", sandboxId: "sandbox" },
        window: { kind: "hours", hours: 24 },
        timezone: "UTC",
        enabled: true,
      });
    const first = renderHook(useResource, { wrapper });
    await settle(1);
    await act(async () => {
      const cache = queryClient.getQueryCache();
      const done = Promise.withResolvers<void>();
      const check = () => {
        const query = cache
          .getAll()
          .find((entry) =>
            entry.queryKey.includes("host.usage.sandboxResources"),
          );
        if (
          query?.state.status === "success" &&
          query.state.fetchStatus === "idle"
        )
          done.resolve();
      };
      const unsubscribe = cache.subscribe(check);
      check();
      await done.promise;
      unsubscribe();
    });
    const cached = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.includes("host.usage.sandboxResources"));
    expect(cached?.state.data).toEqual(answer);
    await advance(300_000);
    await settle(2);
    await advance(1_000);
    first.unmount();
    renderHook(useResource, { wrapper });
    await advance(0);
    expect(handler).toHaveBeenCalledTimes(2);
    await advance(298_999);
    expect(handler).toHaveBeenCalledTimes(2);
    await advance(1);
    await settle(3);
    act(() => held.resolve(answer));
  });
  it("measures the next automatic refresh from a manual retry", async () => {
    const handler = vi
      .fn<
        (
          request: HostSandboxResourcesRequest,
        ) => Promise<HostSandboxResourcesResponse>
      >()
      .mockResolvedValue(answer);
    const { requester, wrapper, settle } = fixture(handler);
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
    await settle(1);
    await advance(299_000);
    await act(async () => {
      await view.result.current.refetch();
    });
    await settle(2);
    await advance(1_000);
    expect(handler).toHaveBeenCalledTimes(2);
    await advance(299_000);
    await settle(3);
  });
  it.each(["not-offered", "unavailable"] as const)(
    "advances calendar bounds while retaining %s during refresh",
    async (coverage) => {
      const known = { ...answer, coverage };
      let finish:
        | ((response: HostSandboxResourcesResponse) => void)
        | undefined;
      const handler = vi
        .fn<
          (
            request: HostSandboxResourcesRequest,
          ) => Promise<HostSandboxResourcesResponse>
        >()
        .mockResolvedValueOnce(known)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
      const { requester, wrapper, settle } = fixture(handler);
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
      await settle(1);
      const first = handler.mock.calls[0][0];
      expect(first.fromAtMs).toBe(Date.parse("2026-12-06T00:00:00Z"));
      await advance(300_000);
      await settle(2);
      expect(
        handler.mock.calls[1][0].toAtMs - first.toAtMs,
      ).toBeGreaterThanOrEqual(300_000);
      expect(handler.mock.calls[1][0].fromAtMs).toBe(first.fromAtMs);
      expect(result.result.current.data?.coverage).toBe(coverage);
      const resolve = finish;
      if (resolve === undefined) throw new Error("Expected in-flight request");
      act(() => {
        resolve(known);
      });
    },
  );
});
