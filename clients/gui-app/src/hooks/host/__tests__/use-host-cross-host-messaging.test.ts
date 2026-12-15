import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostStatusCrossHostMessaging } from "@traycer/protocol/host/status/contracts";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useHostCrossHostMessaging } from "@/hooks/host/use-host-cross-host-messaging";

// The hook runs over the real `useHostQuery`, the real query client and a real
// `HostClient`; only the host's answers and the resolver that names a host's
// client are the test's.
const hostClientRef = vi.hoisted((): { value: unknown } => ({ value: null }));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClientRef.value,
}));

type HostStatus = ResponseOfMethod<HostRpcRegistry, "host.status">;

const PAUSED: HostStatusCrossHostMessaging = {
  state: "paused",
  pausedSince: 1_700_000_000_000,
  nextRetryAt: null,
  cause: "transient",
};
const POLL_MS = 10_000;

/** What `host.status` answers; the counters move on every poll. */
function hostStatus(
  crossHostMessaging: HostStatusCrossHostMessaging | null,
  busySessionCount: number,
): HostStatus {
  return {
    ready: true,
    hostVersion: "1.2.3",
    protocolVersion: { major: 1, minor: 0 },
    busy: false,
    busySessionCount,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: null,
    updateTransaction: null,
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

interface World {
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  /** The next answer, and every one after it, until it is changed. */
  answer: () => HostStatus;
  dispose: () => void;
}

function mountWorld(): World {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const world: World = {
    queryClient,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-cross-host",
      handlers: { "host.status": () => world.answer() },
    }),
    Wrapper: (props) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
    answer: () => hostStatus(null, 0),
    dispose: () => {
      client.dispose();
      queryClient.clear();
    },
  };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: world.messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  hostClientRef.value = client.createRequester(mockLocalHostEntry);
  return world;
}

/**
 * Advances the clock, then once more with no time: TanStack hands an answer to
 * its observers on a zero-delay timer, which the last tick leaves pending.
 */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(0);
  });
}

function hostStatusCalls(world: World): number {
  return world.messenger.calls.filter((call) => call.method === "host.status")
    .length;
}

function mountHook(world: World) {
  let renders = 0;
  const hook = renderHook(
    () => {
      renders += 1;
      return useHostCrossHostMessaging(mockLocalHostEntry.hostId);
    },
    { wrapper: world.Wrapper },
  );
  return { hook, renders: () => renders };
}

/**
 * One poll's worth of refetch, without waiting on the 10 s interval, and the
 * zero-delay timer on which TanStack hands the answer to its observers.
 */
async function poll(world: World): Promise<void> {
  await act(async () => {
    await world.queryClient.refetchQueries();
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("useHostCrossHostMessaging", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    hostClientRef.value = null;
  });

  it("is null before any answer, then the host's reading", async () => {
    const world = mountWorld();
    world.answer = () => hostStatus(PAUSED, 0);
    const { hook } = mountHook(world);
    expect(hook.result.current).toBeNull();

    await advance(0);

    expect(hook.result.current).toEqual(PAUSED);
    world.dispose();
  });

  it("is null for a host that does not report it", async () => {
    const world = mountWorld();
    const { hook } = mountHook(world);

    await advance(0);

    expect(hook.result.current).toBeNull();
    world.dispose();
  });

  // The answer moves on every poll (the counters), the reading only now and
  // then.
  it("renders only when the reading moves, not when a poll repeats it with other fields moved", async () => {
    const world = mountWorld();
    world.answer = () => hostStatus({ ...PAUSED }, 1);
    const { hook, renders } = mountHook(world);
    await advance(0);
    expect(hook.result.current).toEqual(PAUSED);
    const reading = hook.result.current;
    const rendersBefore = renders();

    world.answer = () => hostStatus({ ...PAUSED }, 7);
    await poll(world);

    expect(hostStatusCalls(world)).toBe(2);
    expect(hook.result.current).toBe(reading);
    expect(renders()).toBe(rendersBefore);

    const resumed: HostStatusCrossHostMessaging = {
      state: "ok",
      pausedSince: null,
      nextRetryAt: null,
      cause: null,
    };
    world.answer = () => hostStatus(resumed, 8);
    await poll(world);

    expect(hook.result.current).toEqual(resumed);
    expect(renders()).toBe(rendersBefore + 1);
    world.dispose();
  });

  describe("over time", () => {
    it("polls the host's status once the host has a client, and not before", async () => {
      const noClient = mountWorld();
      hostClientRef.value = null;
      const idle = mountHook(noClient);
      await advance(POLL_MS);
      expect(hostStatusCalls(noClient)).toBe(0);
      idle.hook.unmount();

      const withClient = mountWorld();
      const mounted = mountHook(withClient);
      await advance(0);
      expect(hostStatusCalls(withClient)).toBe(1);
      await advance(POLL_MS);
      expect(hostStatusCalls(withClient)).toBe(2);
      mounted.hook.unmount();
      noClient.dispose();
      withClient.dispose();
    });

    it("is null once the answer has gone stale", async () => {
      const world = mountWorld();
      let answered = false;
      world.answer = () => {
        if (answered) throw new Error("the host stopped answering");
        answered = true;
        return hostStatus(PAUSED, 0);
      };
      const { hook } = mountHook(world);
      await advance(0);
      expect(hook.result.current).toEqual(PAUSED);

      await advance(31_000);

      expect(hook.result.current).toBeNull();
      world.dispose();
    });
  });
});
