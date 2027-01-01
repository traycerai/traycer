import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { DialPriority } from "@traycer-clients/shared/host-transport/dial-priority";
import type { IStreamWebSocketFactory } from "@traycer/protocol/host-transport/stream-websocket";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  hostListItemToDirectoryEntry,
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  applyHostKeyPins,
  applyHostPqKeySignal,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import { buildRuntimeHostMessenger } from "@/lib/host/host-messenger";
import { useAuthStore } from "@/stores/auth/auth-store";

const relayHolder = vi.hoisted(() => ({
  factory: null as null | IStreamWebSocketFactory,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory",
  () => ({
    createWhatwgStreamWebSocketFactory: () => ({
      create: (url: string, priority: DialPriority) => {
        if (relayHolder.factory === null) throw new Error("no relay host");
        return relayHolder.factory.create(url, priority);
      },
    }),
  }),
);

vi.mock(
  "@traycer-clients/shared/host-transport/remote/grant-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/grant-client")
      >();
    return {
      ...actual,
      mintRelayPassWithHostTokenViaHttp: () =>
        Promise.resolve({
          kind: "ok" as const,
          grant: { grant: "relay-grant", expiresInSeconds: 300 },
          hostToken: {
            token: "host-token",
            expiresAtMs: Date.now() + 3_600_000,
          },
        }),
    };
  },
);

const echo = defineRpcContract({
  method: "host.echo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ value: z.string() }),
  responseSchema: z.object({ echoed: z.string() }),
});

const registry = defineVersionedRpcRegistry({
  "host.echo": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: echo, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
});

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function echoRelay(): FakeRelayHost {
  const relay = new FakeRelayHost();
  relay.optionalRpcManifest = { "host.echo": { major: 1, minor: 0 } };
  relay.unaryResponseFor = ({ params }) => {
    const request = z.object({ value: z.string() }).parse(params);
    return { result: { echoed: request.value }, error: null };
  };
  relayHolder.factory = relay.factory;
  return relay;
}

function messengerFor(
  hostId: string,
  currentTarget: () => RemoteHostDirectoryEntry,
) {
  const binding = buildRuntimeHostMessenger({
    registry,
    registrationOf: () => undefined,
    resolveTarget: (id): HostDirectoryEntry | null =>
      id === hostId ? currentTarget() : null,
    confirmRowBeforeSignIn: () => Promise.resolve(true),
    auth: null,
    authnBaseUrl: "https://authn.test",
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    }),
    credentialRenewal: null,
    requestId: (() => {
      let id = 0;
      return () => `runtime-messenger-pq-${++id}`;
    })(),
    onRemoteAvailabilityRecovered: () => undefined,
    onRemoteSessionTerminal: () => undefined,
  });
  const bearer = new MutableBearerLease("person-token", "person-1");
  const request = (value: string) =>
    binding.messenger.request(
      "host.echo",
      { value },
      {
        idempotencyKey: null,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        authority: {
          endpoint: {
            hostId,
            websocketUrl: currentTarget().websocketUrl ?? "",
          },
          bearer,
          abortSignal: new AbortController().signal,
        },
      },
    );
  return { binding, request };
}

function registryRow(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): HostListItem {
  return {
    hostId,
    displayName: null,
    platform: "Ubuntu",
    kind: "personal",
    publicKey,
    pqPublicKey,
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: "2026-07-03T11:59:50.000Z",
    },
    updatePolicy: "manual",
  };
}

describe("RuntimeHostMessenger when the directory learns K", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    vi.restoreAllMocks();
    relayHolder.factory = null;
  });

  it("sends the next unary RPC over a real X-Wing session", async () => {
    const relay = echoRelay();

    const hostId = "renderer-learns-pq-key";
    let target: RemoteHostDirectoryEntry = {
      ...remoteEntry(hostId, null),
      publicKey: hex(relay.hostStaticPublicKey),
      pqPublicKey: null,
    };
    const { binding, request } = messengerFor(hostId, () => target);

    useAuthStore.setState({ status: "signed-in" });
    try {
      await expect(request("before-K")).resolves.toEqual({
        echoed: "before-K",
      });
      expect(relay.firstMessageLengths).toEqual([48]);

      target = { ...target, pqPublicKey: relay.hostPqPublicKeyWire };

      await expect(request("after-K")).resolves.toEqual({ echoed: "after-K" });

      expect(relay.firstMessageLengths).toEqual([48, 2384]);
      expect(
        relay.unaryRequests.map(({ method, params }) => [method, params]),
      ).toEqual([
        ["host.echo", { value: "before-K" }],
        ["host.echo", { value: "after-K" }],
      ]);
      expect(relay.unaryRequestConnectionIds).toHaveLength(2);
      expect(relay.unaryRequestConnectionIds[0]).not.toBe(
        relay.unaryRequestConnectionIds[1],
      );
    } finally {
      binding.dispose();
      useAuthStore.setState({ status: "signed-out" });
    }
  });

  it("moves its cached keyless row to hybrid on a K signal the registry never repeats", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const relay = echoRelay();
    const hostId = "renderer-recovers-durable-pq-key";
    const publicKey = hex(relay.hostStaticPublicKey);
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.test",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: false,
      traycerCli: undefined,
    });
    // Every listing omits K, admitted as the production fetcher admits one.
    const directory = new HostDirectoryService({
      runnerHost,
      remoteFetcher: async () => {
        const admitted = await applyHostKeyPins([
          registryRow(hostId, publicKey, null),
        ]);
        return {
          kind: "hosts",
          entries: admitted.map((item) =>
            hostListItemToDirectoryEntry(item, runnerHost.relayBaseUrl),
          ),
        };
      },
      onRegistryPollTick: null,
      authContextId: null,
      credentialGeneration: null,
      localHostIdSeeder: () => Promise.resolve(null),
    });
    const currentTarget = (): RemoteHostDirectoryEntry => {
      const entry = directory.findById(hostId);
      if (entry === null || !isRemoteHostDirectoryEntry(entry))
        throw new Error("no cached remote row");
      return entry;
    };
    const { binding, request } = messengerFor(hostId, currentTarget);

    useAuthStore.setState({ status: "signed-in" });
    try {
      await directory.start();
      await directory.refresh();
      await expect(request("before-recovery")).resolves.toEqual({
        echoed: "before-recovery",
      });
      expect(relay.firstMessageLengths).toEqual([48]);

      // What `DesktopRunnerHost` does with the signal main sends over IPC.
      applyHostPqKeySignal({
        kind: "held",
        hostId,
        publicKey,
        pqPublicKey: relay.hostPqPublicKeyWire,
      });

      expect(currentTarget().pqPublicKey).toBe(relay.hostPqPublicKeyWire);
      await expect(request("after-recovery")).resolves.toEqual({
        echoed: "after-recovery",
      });
      expect(relay.firstMessageLengths).toEqual([48, 2384]);
      expect(relay.unaryRequestConnectionIds[0]).not.toBe(
        relay.unaryRequestConnectionIds[1],
      );

      // A new listing that still omits K is refused, not served from cache.
      await directory.refresh();
      expect(directory.findById(hostId)).toBeNull();
      expect(relay.firstMessageLengths).toEqual([48, 2384]);
    } finally {
      binding.dispose();
      directory.dispose();
      useAuthStore.setState({ status: "signed-out" });
    }
  });
});
