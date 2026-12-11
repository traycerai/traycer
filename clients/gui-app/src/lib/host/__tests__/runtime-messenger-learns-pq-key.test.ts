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
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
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

describe("RuntimeHostMessenger when the directory learns K", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    relayHolder.factory = null;
  });

  it("sends the next unary RPC over a real X-Wing session", async () => {
    const relay = new FakeRelayHost();
    relay.optionalRpcManifest = { "host.echo": { major: 1, minor: 0 } };
    relay.unaryResponseFor = ({ params }) => {
      const request = z.object({ value: z.string() }).parse(params);
      return { result: { echoed: request.value }, error: null };
    };
    relayHolder.factory = relay.factory;

    const hostId = "renderer-learns-pq-key";
    let target: RemoteHostDirectoryEntry = {
      ...remoteEntry(hostId, null),
      publicKey: hex(relay.hostStaticPublicKey),
      pqPublicKey: null,
    };
    const binding = buildRuntimeHostMessenger({
      registry,
      resolveTarget: (id): HostDirectoryEntry | null =>
        id === hostId ? target : null,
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
            endpoint: { hostId, websocketUrl: target.websocketUrl ?? "" },
            bearer,
            abortSignal: new AbortController().signal,
          },
        },
      );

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
});
