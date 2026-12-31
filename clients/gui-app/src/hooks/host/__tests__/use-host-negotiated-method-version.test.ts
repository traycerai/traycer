import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  useHostNegotiatedMethodVersion,
  useHostNegotiatedMethodVersions,
} from "@/hooks/host/use-host-negotiated-method-version";

// null means version unknown. false requires a negotiated absence.
describe("useHostNegotiatedMethodVersion", () => {
  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
  });

  function buildClient(): HostClient<HostRpcRegistry> {
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      messenger,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    });
    const client = spine.createRequester(mockLocalHostEntry);
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
    return client;
  }

  it("reads null when there is no client", () => {
    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(null, "epic.createChat"),
    );
    expect(result.current).toBeNull();
  });

  it("reads null when the bound host has not completed a handshake", () => {
    const client = buildClient();
    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "epic.createChat"),
    );
    expect(result.current).toBeNull();
  });

  it("reads false when the host negotiated but does not advertise the method", () => {
    const client = buildClient();
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "epic.listChats": { major: 1, minor: 0 },
    });

    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "epic.createChat"),
    );
    expect(result.current).toBe(false);
  });

  it("reads the exact negotiated version when the host advertises the method", () => {
    const client = buildClient();
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "epic.createChat": { major: 2, minor: 3 },
    });

    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "epic.createChat"),
    );
    expect(result.current).toEqual({ major: 2, minor: 3 });
  });

  // A legacy recording can establish presence without a version.
  it("reads null, not false, for a method present only in a legacy name-only recording", () => {
    const client = buildClient();
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, ["epic.createChat"]);

    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "epic.createChat"),
    );
    expect(result.current).toBeNull();
  });

  // A newer name-only recording invalidates the cached version.
  it("reads null, not the old version, when a legacy recording supersedes a full manifest", () => {
    const client = buildClient();
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "epic.createChat": { major: 2, minor: 3 },
    });
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, ["epic.createChat"]);

    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "epic.createChat"),
    );
    expect(result.current).toBeNull();
  });
});

describe("useHostNegotiatedMethodVersions", () => {
  const HOST_UNKNOWN = "host-unknown";
  const HOST_ABSENT = "host-absent";
  const HOST_READY = "host-ready";
  const HOST_IDS = [HOST_UNKNOWN, HOST_ABSENT, HOST_READY] as const;

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
  });

  it("separates unknown, negotiated-absent, and versioned hosts in one map", () => {
    recordNegotiatedHostManifest(HOST_ABSENT, {
      "epic.listChats": { major: 1, minor: 0 },
    });
    recordNegotiatedHostManifest(HOST_READY, {
      "epic.createChat": { major: 1, minor: 2 },
    });

    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersions(HOST_IDS, "epic.createChat"),
    );

    expect(result.current.get(HOST_UNKNOWN)).toBeNull();
    expect(result.current.get(HOST_ABSENT)).toBe(false);
    expect(result.current.get(HOST_READY)).toEqual({ major: 1, minor: 2 });
  });

  it("returns a referentially stable map when nothing changed", () => {
    recordNegotiatedHostManifest(HOST_READY, {
      "epic.createChat": { major: 1, minor: 2 },
    });

    const { result, rerender } = renderHook(() =>
      useHostNegotiatedMethodVersions(HOST_IDS, "epic.createChat"),
    );
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});

describe("useHostNegotiatedMethodVersion on a build with a server pool", () => {
  // The tier plan is frozen per process from the build; this file's build has a pool.
  beforeAll(() => {
    settleProcessHostRpcTierPlan(poolEntry);
  });

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
  });

  function clientOnLocalHost(): HostClient<HostRpcRegistry> {
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-1",
        handlers: {},
      }),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    });
    return spine.createRequester(mockLocalHostEntry);
  }

  it("reads an account-wide method from the pool's manifest, not the client host's", () => {
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "environment.host.list": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "environment.host.list": { major: 1, minor: 0 },
    });

    const client = clientOnLocalHost();
    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "environment.host.list"),
    );
    expect(result.current).toEqual({ major: 1, minor: 1 });
  });

  it("reads false when the pool lacks an account-wide method the client host has", () => {
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listChats": { major: 1, minor: 0 },
    });
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "environment.host.list": { major: 1, minor: 0 },
    });

    const client = clientOnLocalHost();
    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "environment.host.list"),
    );
    expect(result.current).toBe(false);
  });

  it("still reads a host method from the client host's manifest", () => {
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "epic.createChat": { major: 1, minor: 0 },
    });

    const client = clientOnLocalHost();
    const { result } = renderHook(() =>
      useHostNegotiatedMethodVersion(client, "epic.createChat"),
    );
    expect(result.current).toEqual({ major: 1, minor: 0 });
  });
});
