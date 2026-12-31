import { stableTestHostRequester } from "@/lib/host/test-support/stable-host-requester";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";

// Requests follow the client's bound messenger. A host ID in the params or
// cache key cannot route them. Check the endpoint with ambient host A and
// pin B so using the ambient client fails even with the correct params.
const HOST_B: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-b",
  websocketUrl: "ws://127.0.0.1:59998/stream",
};

const directory: ReadonlyArray<HostDirectoryEntry> = [
  mockLocalHostEntry,
  HOST_B,
];

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

function getSpine(): HostClient<HostRpcRegistry> {
  if (spineRef.value === null) {
    throw new Error("test spine not configured");
  }
  return spineRef.value;
}

vi.mock("@/lib/host/runtime", () => ({
  useHostRuntimeClient: getSpine,
  useHostBinding: () => ({ hostClient: getSpine(), hostId: null }),
  useHostClient: () =>
    stableTestHostRequester(getSpine(), mockLocalHostEntry.hostId),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: directory }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ authnBaseUrl: "https://authn.test" }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: "host-b",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
  }),
}));

import { useGitCapabilitiesQuery } from "@/hooks/git/use-git-capabilities-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

const messengerRef: { value: MockHostMessenger<HostRpcRegistry> | null } = {
  value: null,
};

function endpointHostIdOfFirstCall(): string | undefined {
  return messengerRef.value?.calls[0]?.authority.endpoint.hostId;
}

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    props.children,
  );
}

beforeEach(() => {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: {
      "git.getCapabilities": () => ({
        available: true,
        gitVersion: "2.44.0",
        reason: null,
      }),
    },
  });
  messengerRef.value = messenger;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    messenger,
    findHostById: (hostId) =>
      directory.find((entry) => entry.hostId === hostId) ?? null,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  spineRef.value = spine;
});

afterEach(() => {
  cleanup();
  spineRef.value = null;
  messengerRef.value = null;
});

describe("a pinned surface's unary reads reach the pinned host", () => {
  it("asks the SURFACE's host about git capabilities, not the app-wide one", async () => {
    renderHook(
      () =>
        useGitCapabilitiesQuery({
          hostId: HOST_B.hostId,
          runningDir: "/repo",
          enabled: true,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(messengerRef.value?.calls.length).toBeGreaterThan(0);
    });
    expect(endpointHostIdOfFirstCall()).toBe(HOST_B.hostId);
  });

  it("follows the app-wide host when the surface names none - the control", async () => {
    // A null pin follows the app. The capabilities hook disables that query,
    // so exercise its resolver directly to rule out hardwired routing.
    const { result } = renderHook(() => useHostClientForHostId(null), {
      wrapper,
    });
    const client = result.current;
    if (client === null) {
      throw new Error("a null host id must resolve to the app-wide client");
    }
    await client.request("git.getCapabilities", {
      hostId: "",
      runningDir: "/repo",
      ignoreWhitespace: false,
    });

    expect(endpointHostIdOfFirstCall()).toBe(mockLocalHostEntry.hostId);
  });
});
