import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  HostClient,
  type HostQueryInvalidationOptions,
  type IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  useRequesterHost,
  useRequesterHostId,
} from "@/hooks/host/use-requester-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useReactiveOwnerIdentityKey } from "@/hooks/host/use-reactive-owner-identity-key";

// When a pinned row arrives, the registry alone must wake React consumers
// without bind(). An unchanged row must leave snapshots stable.

const pingV10 = defineRpcContract({
  method: "host.ping",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ pong: z.literal(true) }),
});

const registry = defineVersionedRpcRegistry({
  "host.ping": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: pingV10, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
});

const directoryRef = vi.hoisted(() => ({
  value: null as LateArrivingDirectory | null,
}));

vi.mock("@/lib/host", () => {
  const configuredDirectory = (): LateArrivingDirectory => {
    if (directoryRef.value === null) {
      throw new Error("test directory not configured");
    }
    return directoryRef.value;
  };
  return {
    useHostDirectory: configuredDirectory,
    useHostBinding: () => ({ directory: configuredDirectory() }),
  };
});

import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";

/** The host whose row has not arrived yet - a machine still booting. */
const LATE_HOST_ID = "late-host";
const LATE_HOST: HostDirectoryEntry = {
  hostId: LATE_HOST_ID,
  label: "Late Host",
  kind: "remote",
  websocketUrl: "wss://late.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};
const BOOTING_LATE_HOST: HostDirectoryEntry = {
  ...LATE_HOST,
  kind: "local",
  websocketUrl: null,
};

// Use a remote row because the rotation test needs its public key.
const ROTATING_HOST_ID = "rotating-host";
const rotatingHost = (publicKey: string): RemoteHostDirectoryEntry => ({
  ...keylessDirectoryPq,
  hostId: ROTATING_HOST_ID,
  label: "Rotating Host",
  kind: "remote",
  // Every remote host shares one fixed relay attach URL, so a rotation is a
  // same-URL event by construction - the key is the only thing that moves.
  websocketUrl: "wss://rotating.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
  publicKey,
  relayFuseGrace: false,
  sandbox: null,
  owner: null,
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
});

const physicalHostWithOwner = (
  owner: HostOwnerPrincipal,
): RemoteHostDirectoryEntry & { readonly owner: HostOwnerPrincipal } => ({
  ...rotatingHost("same-key"),
  owner,
});

class NoopInvalidator implements IHostQueryInvalidator {
  invalidateHostScope(
    _hostId: string | null,
    _options: HostQueryInvalidationOptions,
  ): void {
    // Cache behavior is not what these cases are about.
  }
}

/** The narrowest directory that can gain a row and say so. */
class LateArrivingDirectory {
  entries: HostDirectoryEntry[] = [];
  private readonly listeners = new Set<() => void>();

  findById(hostId: string): HostDirectoryEntry | null {
    const found = this.entries.find((entry) => entry.hostId === hostId);
    // A FRESH object per read, like production: the local row is rebuilt per
    // snapshot and crosses the IPC bridge as a new object. A registry that
    // compared by reference would report a change on every emit and this
    // suite would pass for the wrong reason.
    return found === undefined ? null : { ...found };
  }

  onChange(listener: () => void): { dispose: () => void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** The host finishes booting and its row lands in the directory. */
  publishLateHost(): void {
    this.entries = [LATE_HOST];
    this.emit();
  }

  publishBootingLateHost(): void {
    this.entries = [BOOTING_LATE_HOST];
    this.emit();
  }

  // Simulate an unrelated change, such as a PID the row omits.
  emitUnchanged(): void {
    this.emit();
  }

  publishRotatingHost(publicKey: string): void {
    this.entries = [rotatingHost(publicKey)];
    this.emit();
  }

  publishPhysicalHostOwner(owner: HostOwnerPrincipal): void {
    this.entries = [physicalHostWithOwner(owner)];
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

function buildPinnedRequester(directory: LateArrivingDirectory): {
  readonly client: HostClient<typeof registry>;
  readonly pinned: HostClient<typeof registry>;
} {
  const provider = new DefaultRequestContextProvider({ origin: "renderer" });
  provider.setSignedIn({
    user: createAuthenticatedUserFixture(undefined),
    bearerToken: "bearer-1",
    operationId: undefined,
    externalAbortSignal: undefined,
  });
  const client = new HostClient<typeof registry>({
    registry,
    messenger: new MockHostMessenger<typeof registry>({
      registry,
      handlers: { "host.ping": () => ({ pong: true }) },
      requestId: () => "req-1",
    }),
    invalidator: new NoopInvalidator(),
    findHostById: (hostId) => directory.findById(hostId),
  });
  client.setRequestContext(provider.current());
  // Pin the ID before its row exists so the requester starts unresolved.
  return { client, pinned: client.createRequesterForHostId(LATE_HOST_ID) };
}

describe("the registry's row-changed signal (P4.2 handoff)", () => {
  afterEach(() => {
    cleanup();
    resetHostConnectionRegistryForTest();
    directoryRef.value = null;
  });

  it("reaches the consumer through the REGISTRY with bind() never called (the post-P4.1 world)", () => {
    const directory = new LateArrivingDirectory();
    const { pinned } = buildPinnedRequester(directory);
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });

    const { result } = renderHook(() => useReactiveHostReadiness(pinned));
    expect(result.current.hostId).toBeNull();
    expect(result.current.isReady).toBe(false);
    expect(result.current.hasRpcEndpoint).toBe(false);
    expect(result.current.canExecute).toBe(false);

    act(() => {
      directory.publishLateHost();
    });

    expect(result.current.hostId).toBe(LATE_HOST_ID);
    expect(result.current.isReady).toBe(true);
    expect(result.current.hasRpcEndpoint).toBe(true);
    expect(result.current.canExecute).toBe(true);
  });

  it("follows a late requester row and its replacement under the same id", () => {
    const directory = new LateArrivingDirectory();
    const { pinned } = buildPinnedRequester(directory);
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });
    const { result } = renderHook(() => ({
      id: useRequesterHostId(pinned),
      row: useRequesterHost(pinned),
    }));
    expect(result.current).toEqual({ id: null, row: null });
    act(() => directory.publishBootingLateHost());
    expect(result.current).toEqual({
      id: LATE_HOST_ID,
      row: BOOTING_LATE_HOST,
    });
    act(() => directory.publishLateHost());
    expect(result.current).toEqual({ id: LATE_HOST_ID, row: LATE_HOST });
    const ready = result.current;
    act(() => directory.emitUnchanged());
    expect(result.current).toBe(ready);
  });

  it("publishes an owner-only change to cached remote directory entry consumers", () => {
    const directory = new LateArrivingDirectory();
    directory.publishPhysicalHostOwner({ kind: "user", id: "user-a" });
    directoryRef.value = directory;
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });

    const { result } = renderHook(() =>
      useHostDirectoryEntry(ROTATING_HOST_ID),
    );
    expect(result.current).toMatchObject({
      kind: "remote",
      owner: { kind: "user", id: "user-a" },
      sandbox: null,
    });

    act(() => {
      directory.publishPhysicalHostOwner({
        kind: "team",
        id: "team-a",
        name: "Alpha",
      });
    });

    expect(result.current).toMatchObject({
      kind: "remote",
      owner: {
        kind: "team",
        id: "team-a",
        name: "Alpha",
      },
      sandbox: null,
    });
  });

  it("wakes a computer's readers when only this person's access to it changed", () => {
    const directory = new LateArrivingDirectory();
    directoryRef.value = directory;
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });
    directory.entries = [{ ...rotatingHost("same-key"), access: 1 }];
    const row = renderHook(() => useHostDirectoryEntry(ROTATING_HOST_ID));
    const wakes = vi.fn();
    const stop = subscribeHostRowChanged(ROTATING_HOST_ID, wakes);

    directory.entries = [{ ...rotatingHost("same-key"), access: 2 }];
    act(() => directory.emitUnchanged());

    expect(wakes).toHaveBeenCalledTimes(1);
    expect(row.result.current?.access).toBe(2);
    act(() => directory.emitUnchanged());
    expect(wakes).toHaveBeenCalledTimes(1);
    stop();
  });

  it("keeps identity ready while a local row boots and enables execution when its endpoint lands", () => {
    const directory = new LateArrivingDirectory();
    directory.publishBootingLateHost();
    const { pinned } = buildPinnedRequester(directory);
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });

    const { result } = renderHook(() => useReactiveHostReadiness(pinned));
    expect(result.current).toMatchObject({
      hostId: LATE_HOST_ID,
      isReady: true,
      hasRpcEndpoint: false,
      canExecute: false,
    });

    act(() => {
      directory.publishLateHost();
    });

    expect(result.current).toMatchObject({
      hostId: LATE_HOST_ID,
      isReady: true,
      hasRpcEndpoint: true,
      canExecute: true,
    });
  });

  it("renders nothing on a directory emit that moved no row this consumer can see", () => {
    const directory = new LateArrivingDirectory();
    directory.entries = [LATE_HOST];
    const { pinned } = buildPinnedRequester(directory);
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });

    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useReactiveHostReadiness(pinned);
    });
    expect(result.current.hostId).toBe(LATE_HOST_ID);
    const rendersAfterMount = renders;

    // The coarse subscription wakes on every emit to discover new rows.
    // findById returns fresh objects, so compare snapshot fields by value
    // to avoid rendering unchanged rows.
    act(() => {
      directory.emitUnchanged();
    });
    expect(renders).toBe(rendersAfterMount);
  });

  // Readiness and owner identity use different fields. The coarse signal
  // must also carry key rotation without a host ID change.
  it("re-projects the owner identity on an R-1 public-key rotation, through the COARSE arm", () => {
    const directory = new LateArrivingDirectory();
    const { client } = buildPinnedRequester(directory);
    directory.publishRotatingHost("pubkey-a");
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });
    const pinnedToRotating = client.createRequesterForHostId(ROTATING_HOST_ID);

    const { result } = renderHook(() =>
      useReactiveOwnerIdentityKey(pinnedToRotating),
    );
    const before = result.current;
    expect(before).toContain("pubkey-a");

    // ONLY the key moves: same id, same relay URL, same version, same status.
    act(() => {
      directory.publishRotatingHost("pubkey-b");
    });

    expect(result.current).not.toBe(before);
    expect(result.current).toContain("pubkey-b");
  });
});
