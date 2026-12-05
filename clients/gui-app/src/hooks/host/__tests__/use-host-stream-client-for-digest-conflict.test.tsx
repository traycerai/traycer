import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  clearHostKeyPinStore,
  holdHostPqKeyDigest,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { hostPqKeyDigest } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { inertHostTokenSource } from "../../../../__tests__/create-fake-runner-host";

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
    useHostClient: () => spine(),
    useHostBinding: () => ({ hostClient: spine(), hostId: null }),
  };
});

const runnerHost = vi.hoisted(() => ({
  hostTokens: null as HostTokenSource | null,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => {
    runnerHost.hostTokens ??= inertHostTokenSource();
    return {
      authnBaseUrl: "http://localhost:5005",
      hostTokens: runnerHost.hostTokens,
    };
  },
}));

import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { resetHostStreamClientCacheForTest } from "@/lib/host/host-stream-client-cache";

const HOST_ID = "host-named-digest";
const HOST_S = staticKeyHex("named-digest");
const HELD_KEY = pqKeyWire("named-digest-held");
const OTHER_KEY = pqKeyWire("named-digest-other");

function row(pqPublicKey: string): RemoteHostDirectoryEntry {
  return {
    ...remoteEntry(HOST_ID, null),
    publicKey: HOST_S,
    pqPublicKey,
    owner: { kind: "user", id: "user-a" },
  };
}

function globalClient(): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: () => null,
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

describe("the named stream hook over a K that conflicts with the digest held for its host and S", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const sockets = vi.fn();

  afterEach(() => {
    cleanup();
    retireAllRemoteSessions();
    resetHostStreamClientCacheForTest();
    clearHostKeyPinStore();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    sockets.mockReset();
    globalClientRef.value = null;
  });

  it("builds no client, mints no grant and opens no socket, then binds on the same hook instance when the row changes to the matching K", async () => {
    globalClientRef.value = globalClient();
    fetchMock.mockRejectedValue(new Error("no network in this test"));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          sockets();
        }
      },
    );
    holdHostPqKeyDigest(
      HOST_ID,
      HOST_S,
      await hostPqKeyDigest(Uint8Array.from(Buffer.from(HELD_KEY, "base64"))),
    );

    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientBindingFor(target, null),
      { initialProps: { target: row(OTHER_KEY) } },
    );

    await waitFor(() => {
      expect(result.current).toBeNull();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sockets).not.toHaveBeenCalled();

    rerender({ target: row(HELD_KEY) });

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    expect(result.current?.transportKey).toBeTruthy();
  });
});
