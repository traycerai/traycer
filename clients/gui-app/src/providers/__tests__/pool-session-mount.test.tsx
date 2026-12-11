import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { useAuthStore } from "@/stores/auth/auth-store";
import { PoolSessionMount } from "@/providers/pool-session-mount";

const surface = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: (): HostClient<HostRpcRegistry> => {
    if (surface.client === null) throw new Error("no host client");
    return surface.client;
  },
}));

/**
 * The mount opens the pool's session with one `host.status`. A same-user fresh
 * request context retires that session while the client, the user and the
 * authorization all stay equal, so the mount sends again for each fresh
 * context, and only for one.
 */

settleProcessHostRpcTierPlan(poolEntry);

let statusRequests = 0;
let client: HostClient<HostRpcRegistry>;

function newClient(): HostClient<HostRpcRegistry> {
  return new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-pool-mount",
      handlers: {
        "host.status": () => {
          statusRequests += 1;
          return Promise.reject(new Error("the pool is not answering"));
        },
      },
    }),
    findHostById: (hostId) => (hostId === poolEntry.hostId ? poolEntry : null),
  });
}

function signIn(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "pool-user", userName: "Pool", email: "pool@example.com" },
      { userId: "pool-user", username: "Pool" },
      [],
    );
}

function freshContext() {
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: "tok",
  });
}

beforeEach(() => {
  statusRequests = 0;
  client = newClient();
  surface.client = client;
  signIn();
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  surface.client = null;
});

describe("<PoolSessionMount />", () => {
  it("opens the pool once for its context, sends again for each fresh context of the same user, and not for the same one", async () => {
    const first = freshContext();
    client.setRequestContext(first);
    const view = render(<PoolSessionMount />);
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(1);

    // A re-render and the same context again change nothing.
    view.rerender(<PoolSessionMount />);
    act(() => {
      client.setRequestContext(first);
    });
    expect(statusRequests).toBe(1);

    // A fresh context of the same user, the client untouched: it retires the
    // pool's session, so the mount opens the new one.
    act(() => {
      client.setRequestContext(freshContext());
    });
    expect(statusRequests).toBe(2);
  });

  it("sends nothing without a context, and nothing once signed out", async () => {
    render(<PoolSessionMount />);
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(0);

    act(() => {
      client.setRequestContext(freshContext());
    });
    expect(statusRequests).toBe(1);

    act(() => {
      useAuthStore.getState().setSignedOut();
      client.setRequestContext(freshContext());
    });
    expect(statusRequests).toBe(1);
  });
});
