import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defineVersionedRpcRegistry,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  defineVersionedStreamRpcRegistry,
  type VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  HOST_HAS_PQ_KEY_FATAL_CODE,
  hostPqKeyDigest,
} from "@traycer/protocol/host-transport/remote/noise-channel";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
} from "../../../auth/host-token-source";
import type { OpenFrameBearerSource } from "../../../auth/bearer-source";
import { clearHostKeyPinStore } from "../../../host-client/host-key-pin";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import { createRemoteHostTransport } from "../create-remote-transport";
import { FakeRelayHost } from "./fake-relay-host";

// The floor is a build constant that is true on this branch; these cases run the
// shared factory and the real channel as a build with the floor off would.
vi.mock("@traycer/protocol/host/minimum-host-version", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer/protocol/host/minimum-host-version")
    >();
  return { ...actual, APP_BUILD_PQ_FLOOR: false };
});

const WAIT = { timeout: 10_000, interval: 25 } as const;
const emptyRpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});
const emptyStreamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRegistryForTest();

function defineVersionedStreamRegistryForTest(): VersionedStreamRpcRegistry {
  return defineVersionedStreamRpcRegistry({});
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function wireBytes(wire: string): Uint8Array {
  return Uint8Array.from(Buffer.from(wire, "base64"));
}

interface Dialer {
  readonly digests: Uint8Array[];
  readonly build: (hostPqPublicKey: string | null) => ReturnType<
    typeof createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >
  >;
}

function dialerFor(relay: FakeRelayHost, hostId: string): Dialer {
  const digests: Uint8Array[] = [];
  const bearerSource: OpenFrameBearerSource = {
    getBearerToken: () => "floor-off-bearer",
    identity: { userId: "user-floor-off" },
  };
  return {
    digests,
    build: (hostPqPublicKey) =>
      createRemoteHostTransport<VersionedRpcRegistry, VersionedStreamRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId,
        userId: "user-floor-off",
        relayAttachUrl: "wss://relay.invalid/attach",
        authnBaseUrl: "https://authn.invalid",
        hostPublicKey: hex(relay.hostStaticPublicKey),
        hostPqPublicKey,
        onHostPqKeyDigest: (digest) => digests.push(digest),
        bearer: () => bearerSource,
        hostTokens: createHostTokenSource({
          persistence: createMemoryHostTokenPersistence(),
          mint: (): Promise<HostTokenMintOutcome> =>
            Promise.resolve({ kind: "no-sign-in" }),
          signIn: null,
          now: () => Date.now(),
        }),
        door: null,
        showsNobodySignedIn: false,
        onState: () => undefined,
        cloudAuthorized: () => true,
        auth: null,
        clock: null,
        rpcRegistry: emptyRpcRegistry,
        streamRegistry: emptyStreamRegistry,
        webSocketFactory: relay.factory,
        requestId: () => "req-floor-off",
        proactiveWakeEligible: true,
        evidence: NO_TRANSPORT_EVIDENCE,
      }),
  };
}

describe("with APP_BUILD_PQ_FLOOR false", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubGrants(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              grant: "jws-floor-off",
              role: "client",
              expires_in: 120,
              session_grant: "host-token-floor-off",
              session_grant_expires_in: 120,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
  }

  it("a computer with no key is dialled with the old handshake: a 48-byte first message", async () => {
    stubGrants();
    const relay = new FakeRelayHost();
    const built = dialerFor(relay, "host-floor-off-keyless").build(null);
    if (built === null) throw new Error("expected a keyless host to be dialable");

    built.session.start();
    await vi.waitFor(() => {
      expect(relay.firstMessageLengths).toEqual([48]);
    }, WAIT);

    built.session.close();
  });

  it("one that answers 80 bytes is held and refused: no OPEN, one digest report before the failure, no second v1 dial, a null K stays undialable, a different K is refused and the matching K is dialled with v2", async () => {
    stubGrants();
    const relay = new FakeRelayHost();
    const hostId = "host-floor-off-digest";
    const heldKey = relay.hostPqPublicKeyWire;
    const digest = await hostPqKeyDigest(wireBytes(heldKey));
    relay.v1ReplyPayload = digest;
    const dialer = dialerFor(relay, hostId);
    const built = dialer.build(null);
    if (built === null) throw new Error("expected the first dial to be built");

    built.session.start();
    await vi.waitFor(() => {
      expect(built.session.terminalFatal()?.code).toBe(
        HOST_HAS_PQ_KEY_FATAL_CODE,
      );
    }, WAIT);

    expect(dialer.digests.map(hex)).toEqual([hex(digest)]);
    expect(relay.firstMessageLengths).toEqual([48]);
    expect(relay.openIdentities).toEqual([]);

    // Held: no further old-handshake dial, and another K does not hash to it.
    expect(dialer.build(null)).toBeNull();
    expect(dialer.build(pqKeyWire("not-the-hosts-key"))).toBeNull();
    expect(relay.firstMessageLengths).toEqual([48]);

    const matching = dialer.build(heldKey);
    if (matching === null) throw new Error("expected the matching K to be dialable");
    matching.session.start();
    await vi.waitFor(() => {
      expect(relay.firstMessageLengths).toEqual([48, 2384]);
    }, WAIT);

    matching.session.close();
    built.session.close();
  });
});
