import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { StaleHostBindingAuthorityError } from "@traycer-clients/shared/host-client/host-binding-authority-error";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";

const globalClientRef = vi.hoisted(() => ({
  value: null as HostClient<HostRpcRegistry> | null,
}));
const remoteSessionReadyRef = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => remoteSessionReadyRef.value,
}));

// Named hosts resolve through the runtime client independently of selection.
vi.mock("@/lib/host/runtime", () => ({
  useHostRuntimeClient: () => {
    if (globalClientRef.value === null) {
      throw new Error("test global client not configured");
    }
    return globalClientRef.value;
  },
}));

// Remote attach grants need the auth URL. Local targets do not use it.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ authnBaseUrl: "https://authn.test" }),
}));

import {
  buildDialableHostClient,
  useHostClientFor,
} from "@/hooks/host/use-host-client-for";

class RetryTestWebSocket {
  static readonly instances: RetryTestWebSocket[] = [];

  readonly url: string;
  private readonly errorListeners = new Set<() => void>();

  constructor(url: string) {
    this.url = url;
    RetryTestWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: () => void): void {
    if (type === "error") {
      this.errorListeners.add(listener);
    }
  }

  send(_data: string): void {}

  close(_code: number, _reason: string): void {}

  emitError(): void {
    for (const listener of this.errorListeners) {
      listener();
    }
  }

  static reset(): void {
    RetryTestWebSocket.instances.length = 0;
  }
}

// The unbound global client needs a directory entry for each target.
const knownHostEntries = new Map<string, HostDirectoryEntry>([
  [mockLocalHostEntry.hostId, mockLocalHostEntry],
]);

function buildGlobalClient(withContext: boolean): HostClient<HostRpcRegistry> {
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
  if (withContext) {
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
  }
  return client;
}

const TARGET_B: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-b",
  websocketUrl: "ws://127.0.0.1:59999/stream",
};

const OFFLINE_REMOTE_TARGET: RemoteHostDirectoryEntry = {
  ...keylessDirectoryPq,
  hostId: "host-remote",
  label: "Remote host",
  kind: "remote",
  websocketUrl: "wss://relay.test/attach",
  version: "1.2.3",
  transportDialability: "not-dialable",
  publicKey: "public-key",
  owner: null,
  relayFuseGrace: false,
  sandbox: null,
  remoteStatus: {
    connectivity: "offline",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
};

describe("useHostClientFor", () => {
  afterEach(() => {
    cleanup();
    globalClientRef.value = null;
    remoteSessionReadyRef.value = false;
    knownHostEntries.delete(OFFLINE_REMOTE_TARGET.hostId);
    RetryTestWebSocket.reset();
    vi.unstubAllGlobals();
  });

  it("returns null when there is no target", () => {
    globalClientRef.value = buildGlobalClient(true);
    const { result } = renderHook(() => useHostClientFor(null));
    expect(result.current).toBeNull();
  });

  it("binds the chosen host and threads the shared request context without moving the global active host", () => {
    const globalClient = buildGlobalClient(true);
    globalClientRef.value = globalClient;
    const { result } = renderHook(() => useHostClientFor(TARGET_B));
    const client = result.current;
    expect(client).toBeInstanceOf(HostClient);
    expect(client?.getActiveHostId()).toBe("host-b");
    expect(client?.getActiveHost()?.websocketUrl).toBe(TARGET_B.websocketUrl);
    // Authentication belongs to the user across hosts.
    expect(client?.getRequestContext()).toBe(globalClient.getRequestContext());
    // A transient requester must leave the global client unbound.
    expect(globalClient.getActiveHostId()).toBeNull();
  });

  // A context change must reach the hook without an unrelated render.
  it("builds the client once the spine signs in", () => {
    const globalClient = buildGlobalClient(false);
    globalClientRef.value = globalClient;
    const { result } = renderHook(() => useHostClientFor(TARGET_B));
    expect(result.current).toBeNull();

    act(() => {
      globalClient.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-1",
        }),
      );
    });
    expect(result.current?.getActiveHostId()).toBe("host-b");
  });

  it("memoizes for a stable target and rebuilds for a different host", () => {
    globalClientRef.value = buildGlobalClient(true);
    const { result, rerender } = renderHook(
      ({ target }) => useHostClientFor(target),
      { initialProps: { target: TARGET_B } },
    );
    const first = result.current;
    expect(first).not.toBeNull();

    rerender({ target: TARGET_B });
    expect(result.current).toBe(first);

    const targetC: HostDirectoryEntry = { ...TARGET_B, hostId: "host-c" };
    rerender({ target: targetC });
    expect(result.current).not.toBe(first);
    expect(result.current?.getActiveHostId()).toBe("host-c");
  });

  it("reacts to remote-session readiness without a directory-row replacement", () => {
    globalClientRef.value = buildGlobalClient(true);
    knownHostEntries.set(OFFLINE_REMOTE_TARGET.hostId, OFFLINE_REMOTE_TARGET);
    const { result, rerender } = renderHook(() =>
      useHostClientFor(OFFLINE_REMOTE_TARGET),
    );

    expect(result.current).toBeNull();

    remoteSessionReadyRef.value = true;
    rerender();
    expect(result.current?.getActiveHostId()).toBe(
      OFFLINE_REMOTE_TARGET.hostId,
    );

    remoteSessionReadyRef.value = false;
    rerender();
    expect(result.current).toBeNull();
  });

  it("routes through the provider client instead of creating a transient messenger", async () => {
    vi.stubGlobal("WebSocket", RetryTestWebSocket);
    const hostA: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "host-a",
      websocketUrl: "ws://host-a/rpc",
    };
    const hostB: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "host-b",
      websocketUrl: "ws://host-b/rpc",
    };
    knownHostEntries.set(hostA.hostId, hostA);
    const globalClient = buildGlobalClient(true);
    const client = buildDialableHostClient(globalClient, hostA);
    if (client === null) {
      throw new Error("Expected a host-pinned transient client");
    }

    // Dispatch rechecks the directory. Removing A must invalidate its
    // requester even though B is available.
    knownHostEntries.delete(hostA.hostId);
    knownHostEntries.set(hostB.hostId, hostB);
    const request = client.request("terminal.kill", { sessionId: "session-a" });
    await expect(request).rejects.toBeInstanceOf(
      StaleHostBindingAuthorityError,
    );
    expect(RetryTestWebSocket.instances).toHaveLength(0);
  });
});
