import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { useWatchHostScope } from "@/hooks/host-scope/use-watch-host-scope";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

// The real watch scope over the real host-scope model and selection store;
// only the host list (the account's registered computers) and the clients are
// stood in. A registered computer that is offline is listed, never serving.

const COMPUTER_ID = "computer-p";
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({
    selectionAuthority: {
      activate: () => Promise.resolve({ ok: true as const }),
    },
    hostManagement: null,
  }),
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { useDerivedEffectiveHostId } =
    await import("@/hooks/host/use-effective-host-id");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: COMPUTER_ID,
            isLocalMachine: false,
            isActive: false,
            connectable: false,
          }),
        ],
        activeHostId: useDerivedEffectiveHostId(),
      }),
  };
});

const ambient = vi.hoisted(() => ({ client: null as object | null }));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => ambient.client };
});

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));

function ambientClient(): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: () => null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-watch-scope-cloud",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-watch-scope-cloud",
    }),
  );
  return client;
}

function renderWatchScope() {
  ambient.client = ambientClient();
  return renderHook(() => useWatchHostScope(), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    ),
  });
}

afterEach(() => {
  cleanup();
  useWatchHostStore.setState({ scopedHostId: null, scopedHostName: null });
  window.localStorage.clear();
  ambient.client = null;
});

describe("useWatchHostScope on Traycer cloud", () => {
  it("names no computer while a registered computer is listed offline and the authority has no computer", () => {
    mountTestSelectionAuthority({ hosts: [] });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();

    const { result } = renderWatchScope();

    expect(result.current.scope.hosts.map((host) => host.hostId)).toEqual([
      COMPUTER_ID,
    ]);
    expect(result.current.scope.host).toBeNull();
    expect(result.current.scope.hostId).toBeNull();
    expect(result.current.hasExplicitPick).toBe(false);
  });
});
