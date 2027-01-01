import {
  memoryRegistrations,
  observeHostRegistrations,
} from "@traycer-clients/shared/host-client/host-registration";
import type { HostPqKeySignal as MainSignal } from "../../ipc-contracts/platform-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  applyHostKeyPins,
  applyHostPqKeySignal,
  clearHostKeyPinStore,
  snapshotHostPqKeySignals,
  type HostPqKeySignal,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { createRemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { startWithHostPqSignals } from "../start-with-host-pq-signals";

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

const rpcRegistry = defineVersionedRpcRegistry({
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

const streamRegistry = defineVersionedStreamRpcRegistry({});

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
  return relay;
}

function registryRow(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): HostListItem {
  return {
    hostId,
    displayName: null,
    platform: null,
    kind: "personal",
    publicKey,
    pqPublicKey,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
    updatePolicy: "manual",
  };
}

/**
 * The window's first unary call for a listed row: admitted as a listing admits
 * it, then dialed. `"refused"` when either step turns the host away.
 */
async function firstUnaryDial(
  relay: FakeRelayHost,
  hostId: string,
  pqPublicKey: string | null,
): Promise<"refused" | "answered"> {
  const publicKey = hex(relay.hostStaticPublicKey);
  const [admitted] = await applyHostKeyPins([
    registryRow(hostId, publicKey, pqPublicKey),
  ]);
  if (admitted === undefined) return "refused";
  const bearer = {
    getBearerToken: () => "person-token",
    identity: { userId: "person-1" },
  };
  const transport = createRemoteHostTransport({
    registration: undefined,
    clientIdentity: TEST_CLIENT_IDENTITY,
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: null,
    hostId,
    userId: "person-1",
    relayAttachUrl: "wss://relay.invalid/attach",
    authnBaseUrl: "https://authn.invalid",
    hostPublicKey: publicKey,
    hostPqPublicKey: admitted.pqPublicKey ?? null,
    bearer: () => bearer,
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    }),
    door: null,
    showsNobodySignedIn: false,
    onState: () => undefined,
    cloudAuthorized: () => true,
    auth: null,
    clock: null,
    rpcRegistry,
    streamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => "req-first-dial",
    proactiveWakeEligible: true,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  if (transport === null) return "refused";
  await expect(
    transport.messenger.request(
      "host.echo",
      { value: "first" },
      {
        idempotencyKey: null,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        authority: {
          endpoint: { hostId, websocketUrl: "wss://relay.invalid/attach" },
          bearer,
          abortSignal: new AbortController().signal,
        },
      },
    ),
  ).resolves.toEqual({ echoed: "first" });
  return "answered";
}

/**
 * What main answers a new window with after it learned `signals`. The pins are
 * cleared afterwards, because the window is a process that has seen nothing.
 */
function mainSnapshotOf(
  signals: readonly HostPqKeySignal[],
): readonly HostPqKeySignal[] {
  for (const signal of signals) applyHostPqKeySignal(signal);
  const snapshot = snapshotHostPqKeySignals();
  clearHostKeyPinStore();
  return snapshot;
}

function pqBridge() {
  const handlers = new Set<(signal: MainSignal) => void>();
  const snapshot = Promise.withResolvers<readonly MainSignal[]>();
  return {
    bridge: {
      onPqSignal: (handler: (signal: MainSignal) => void) => {
        handlers.add(handler);
        return { dispose: () => void handlers.delete(handler) };
      },
      snapshotPqSignals: () => snapshot.promise,
    },
    answerSnapshot: snapshot.resolve,
    emit: (signal: MainSignal): void => {
      for (const handler of handlers) handler(signal);
    },
    listenerCount: () => handlers.size,
  };
}

function signalFor(
  kind: HostPqKeySignal["kind"],
  relay: FakeRelayHost,
  hostId: string,
): HostPqKeySignal {
  const publicKey = hex(relay.hostStaticPublicKey);
  return kind === "conflict"
    ? { kind, hostId, publicKey }
    : { kind, hostId, publicKey, pqPublicKey: relay.hostPqPublicKeyWire };
}

describe("startWithHostPqSignals", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
  });

  it("applies a registration once across startup overlap and publishes a revision change with identical keys", async () => {
    const main = pqBridge();
    const registry = "https://authn.test/api/v3/hosts";
    const hostId = "office";
    const row = registryRow(hostId, hex(echoRelay().hostStaticPublicKey), null);
    const update = (sequence: number) => ({
      kind: "registrations" as const,
      changes: [
        {
          kind: "registration" as const,
          registry,
          hostId,
          sequence,
          history: {
            accepted: {
              publicKey: row.publicKey,
              pqPublicKey: null,
              registrationRevision: String(sequence),
            },
            pending: null,
          },
        },
      ],
    });
    const seen: string[] = [];
    const stop = observeHostRegistrations((store) => {
      const revision = store.get(registry, hostId)?.accepted
        .registrationRevision;
      if (revision) seen.push(revision);
    });
    try {
      const running = startWithHostPqSignals(main.bridge, async () => {
        expect(
          memoryRegistrations.get(registry, hostId)?.accepted
            .registrationRevision,
        ).toBe("2");
      });
      main.emit(update(1));
      main.emit(update(2));
      main.answerSnapshot([update(1)]);
      await running;
      expect(seen).toEqual(["1", "2"]);
    } finally {
      stop();
    }
  });

  describe.each(["in the snapshot", "live, before the snapshot"] as const)(
    "a signal that comes %s",
    (arrives) => {
      /** Starts a window for which main has `kind` to say, then runs `dials`. */
      async function startedWindow(
        kind: HostPqKeySignal["kind"],
        dials: (relay: FakeRelayHost, hostId: string) => Promise<void>,
      ): Promise<void> {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const relay = echoRelay();
        const hostId = "signalled-host";
        const signal = signalFor(kind, relay, hostId);
        const mainSnapshot = mainSnapshotOf(
          arrives === "in the snapshot" ? [signal] : [],
        );
        const main = pqBridge();
        const start = vi.fn(() => dials(relay, hostId));

        const started = startWithHostPqSignals(main.bridge, start);
        if (arrives === "live, before the snapshot") main.emit(signal);
        expect(start).not.toHaveBeenCalled();
        main.answerSnapshot(mainSnapshot);
        await started;

        expect(start).toHaveBeenCalledTimes(1);
      }

      it("dials hybrid first when the first row offers the held K", async () => {
        await startedWindow("held", async (relay, hostId) => {
          expect(
            await firstUnaryDial(relay, hostId, relay.hostPqPublicKeyWire),
          ).toBe("answered");
          expect(relay.firstMessageLengths).toEqual([2384]);
        });
      });

      it("sends nothing for a first row without the held K, then dials a keyed one", async () => {
        await startedWindow("held", async (relay, hostId) => {
          expect(await firstUnaryDial(relay, hostId, null)).toBe("refused");
          expect(relay.firstMessageLengths).toEqual([]);
          expect(relay.unaryRequests).toEqual([]);

          expect(
            await firstUnaryDial(relay, hostId, relay.hostPqPublicKeyWire),
          ).toBe("answered");
          expect(relay.firstMessageLengths).toEqual([2384]);
        });
      });

      it("sends nothing to a fenced host, whatever its row offers", async () => {
        await startedWindow("conflict", async (relay, hostId) => {
          expect(
            await firstUnaryDial(relay, hostId, relay.hostPqPublicKeyWire),
          ).toBe("refused");
          expect(await firstUnaryDial(relay, hostId, null)).toBe("refused");
          expect(relay.firstMessageLengths).toEqual([]);
          expect(relay.unaryRequests).toEqual([]);
        });
      });
    },
  );

  it("keeps listening while the app starts, then lets go", async () => {
    const relay = echoRelay();
    const hostId = "signalled-while-starting";
    const main = pqBridge();
    main.answerSnapshot([]);

    await startWithHostPqSignals(main.bridge, async () => {
      main.emit(signalFor("conflict", relay, hostId));
      expect(
        await firstUnaryDial(relay, hostId, relay.hostPqPublicKeyWire),
      ).toBe("refused");
      expect(relay.firstMessageLengths).toEqual([]);
    });

    expect(main.listenerCount()).toBe(0);
  });

  it("starts with an ordinary NK dial when main has nothing to say", async () => {
    const relay = echoRelay();
    const main = pqBridge();
    main.answerSnapshot([]);

    await startWithHostPqSignals(main.bridge, async () => {
      expect(await firstUnaryDial(relay, "unsignalled-host", null)).toBe(
        "answered",
      );
    });

    expect(relay.firstMessageLengths).toEqual([48]);
  });
});
