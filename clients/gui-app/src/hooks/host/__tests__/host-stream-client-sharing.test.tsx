import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  adoptHostToken,
  inertHostTokenSource,
} from "../../../../__tests__/create-fake-runner-host";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";

// TWO SURFACES ON ONE HOST HOLD ONE STREAM CLIENT.
//
// Use the real cached WsStreamClient to test whether two surfaces on one
// host share an object. A registry mock can only show what happens once
// that object is shared. Individual surfaces' routing is outside this test.
const globalClientRef = vi.hoisted(() => ({
  value: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host/runtime", () => {
  const spine = () => {
    if (globalClientRef.value === null) {
      throw new Error("test global client not configured");
    }
    return globalClientRef.value;
  };
  return {
    useHostClient: spine,
    // The binding supplies the request context for the user ID.
    // Use the same client for both hooks.
    useHostBinding: () => ({ hostClient: spine(), hostId: null }),
    getHostBindingSnapshot: () => null,
  };
});

// The build effect lists `hostTokens` by identity, so every read in a case
// must answer the same source.
const runnerHost = vi.hoisted(() => ({
  hostTokens: null as HostTokenSource | null,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    authnBaseUrl: "http://localhost:5005",
    hostTokens: runnerHost.hostTokens,
  }),
}));

import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { resetHostStreamClientCacheForTest } from "@/lib/host/host-stream-client-cache";

const knownHostEntries = new Map<string, HostDirectoryEntry>([
  [mockLocalHostEntry.hostId, mockLocalHostEntry],
]);

function buildGlobalClient(): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (hostId) => knownHostEntries.get(hostId) ?? null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return client;
}

const HOST_B: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-b",
  websocketUrl: "ws://127.0.0.1:59999/rpc",
};

const HOST_C: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-c",
  websocketUrl: "ws://127.0.0.1:59998/rpc",
};

// Remote hosts can share a relay URL. Vary only the ID to isolate its role
// in the cache key.
const HOST_D_SHARING_B_ENDPOINT: HostDirectoryEntry = {
  ...HOST_B,
  hostId: "host-d",
};

/** One surface: an independent hook instance, as two re-providers would be. */
function renderSurface(target: HostDirectoryEntry) {
  return renderHook(() => useHostStreamClientBindingFor(target, null));
}

beforeEach(() => {
  runnerHost.hostTokens = inertHostTokenSource();
  // This suite preserves the legacy local-client control path explicitly.
  localStorage.setItem("traycer:disable-local-stream-mux", "");
});

afterEach(() => {
  cleanup();
  resetHostStreamClientCacheForTest();
  globalClientRef.value = null;
});

describe("per-host stream clients are shared between surfaces", () => {
  it("tells the surface's client when the host-only token for its own person and computer changes", async () => {
    globalClientRef.value = buildGlobalClient();
    const userId =
      globalClientRef.value.getRequestContext()?.identity.userId ?? null;
    const hostTokens = runnerHost.hostTokens;
    if (userId === null || hostTokens === null)
      throw new Error("the case has no signed-in person or token source");
    const notified = vi.spyOn(WsStreamClient.prototype, "notifyBearerRotated");
    try {
      const client = renderSurface(HOST_B).result.current?.client;
      expect(client).toBeInstanceOf(WsStreamClient);
      expect(notified).not.toHaveBeenCalled();

      await adoptHostToken(hostTokens, userId, HOST_B.hostId);

      expect(notified).toHaveBeenCalledTimes(1);
      expect(notified.mock.contexts[0]).toBe(client);
    } finally {
      notified.mockRestore();
    }
  });

  it("gives two surfaces on the SAME host one client object", () => {
    globalClientRef.value = buildGlobalClient();
    const first = renderSurface(HOST_B);
    const second = renderSurface(HOST_B);

    const firstClient = first.result.current?.client;
    const secondClient = second.result.current?.client;
    expect(firstClient).toBeDefined();
    // Shared Git subscriptions include the client instance ID in their key.
    expect(secondClient).toBe(firstClient);
    expect(secondClient?.instanceId).toBe(firstClient?.instanceId);
  });

  it("gives surfaces on DIFFERENT hosts their own clients", () => {
    globalClientRef.value = buildGlobalClient();
    const onB = renderSurface(HOST_B);
    const onC = renderSurface(HOST_C);

    const clientB = onB.result.current?.client;
    const clientC = onC.result.current?.client;
    expect(clientB).toBeDefined();
    expect(clientC).toBeDefined();
    expect(clientC).not.toBe(clientB);
    expect(clientC?.instanceId).not.toBe(clientB?.instanceId);
  });

  it("separates two hosts that share ONE endpoint", () => {
    globalClientRef.value = buildGlobalClient();
    const onB = renderSurface(HOST_B);
    const onD = renderSurface(HOST_D_SHARING_B_ENDPOINT);

    const clientB = onB.result.current?.client;
    const clientD = onD.result.current?.client;
    expect(clientB).toBeDefined();
    expect(clientD).toBeDefined();
    expect(clientD).not.toBe(clientB);
  });

  it("keeps the transport alive when only ONE of the two surfaces unmounts", () => {
    // Closing on the first unmount would strand the remaining surface.
    globalClientRef.value = buildGlobalClient();
    const first = renderSurface(HOST_B);
    const second = renderSurface(HOST_B);
    const shared = second.result.current?.client;
    expect(shared).toBeDefined();

    first.unmount();
    expect(shared?.isClosed()).toBe(false);

    second.unmount();
    expect(shared?.isClosed()).toBe(true);
  });

  it("still defers a pinned transport's close past its own surface's unmount", () => {
    // After this sole consumer unmounts, only the pin keeps the transport open.
    globalClientRef.value = buildGlobalClient();
    const surface = renderSurface(HOST_B);
    const binding = surface.result.current;
    expect(binding).not.toBeNull();
    const client = binding?.client;

    act(() => binding?.pin());
    surface.unmount();
    expect(client?.isClosed()).toBe(false);

    act(() => binding?.unpin());
    expect(client?.isClosed()).toBe(true);
  });

  it("ignores an unpin the surface never pinned, instead of closing a sibling's transport", () => {
    // Asset coalescing can unpin on completion or last release. A surface
    // must not return a sibling's reference and close its shared transport.
    globalClientRef.value = buildGlobalClient();
    const first = renderSurface(HOST_B);
    const second = renderSurface(HOST_B);
    const binding = first.result.current;
    const shared = second.result.current?.client;
    expect(shared).toBeDefined();

    act(() => binding?.pin());
    act(() => binding?.unpin());
    act(() => binding?.unpin());
    first.unmount();

    expect(shared?.isClosed()).toBe(false);
  });
});
