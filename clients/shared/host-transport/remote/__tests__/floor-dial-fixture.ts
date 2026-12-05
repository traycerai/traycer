import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { vi } from "vitest";
import {
  defineVersionedRpcRegistry,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  defineVersionedStreamRpcRegistry,
  type VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
} from "../../../auth/host-token-source";
import type { OpenFrameBearerSource } from "../../../auth/bearer-source";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "../create-remote-transport";
import type { FakeRelayHost } from "./fake-relay-host";

export const WAIT = { timeout: 10_000, interval: 25 } as const;
const emptyRpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});
const emptyStreamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({});

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export function wireBytes(wire: string): Uint8Array {
  return Uint8Array.from(Buffer.from(wire, "base64"));
}

export interface Dialer {
  readonly digests: Uint8Array[];
  readonly build: (
    hostPqPublicKey: string | null,
  ) => RemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  > | null;
  readonly buildSibling: (
    hostPqPublicKey: string | null,
  ) => RemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  > | null;
}

export function dialerFor(relay: FakeRelayHost, hostId: string): Dialer {
  const digests: Uint8Array[] = [];
  const newBearer = (): OpenFrameBearerSource => ({
    getBearerToken: () => "floor-off-bearer",
    identity: { userId: "user-floor-off" },
  });
  const shared = newBearer();
  const buildWith = (
    bearerSource: OpenFrameBearerSource,
    hostPqPublicKey: string | null,
  ): RemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  > | null =>
    createRemoteHostTransport<VersionedRpcRegistry, VersionedStreamRpcRegistry>(
      {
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
      },
    );
  return {
    digests,
    build: (hostPqPublicKey) => buildWith(shared, hostPqPublicKey),
    buildSibling: (hostPqPublicKey) => buildWith(newBearer(), hostPqPublicKey),
  };
}

/** Answers every grant request, so a dial reaches its first Noise message. */
export function stubGrants(): void {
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

/**
 * Answers the first grant request only when `release` runs and every later one at
 * once, so a session started first has its grant pending while another dials.
 */
export function stubGrantsHoldingFirst(): { readonly release: () => void } {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) await held;
      return new Response(
        JSON.stringify({
          grant: `jws-floor-off-${calls}`,
          role: "client",
          expires_in: 120,
          session_grant: `host-token-floor-off-${calls}`,
          session_grant_expires_in: 120,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  return { release };
}
