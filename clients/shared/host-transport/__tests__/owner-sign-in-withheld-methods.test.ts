import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hostTokenBearer,
  hostTokenStreamAuth,
  trackHostTokenMints,
} from "../../auth/host-token-lease";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "../../auth/host-token-source";
import type { HostToken } from "../../auth/host-token-store";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import { resetNegotiatedManifests } from "../negotiated-manifest-registry";
import { resetNegotiatedStreamVersions } from "../negotiated-stream-version-registry";
import {
  createReleasedHostMemory,
  releasedSignOnForLocalRow,
} from "../released-sign-on";
import { resetStreamMethodSupportMemo } from "../stream-method-support-registry";
import { StubStreamWebSocket } from "../__testing__/stub-stream-socket";
import type { IStreamWebSocketFactory } from "../ws-stream-factory";
import { WsStreamClient } from "../ws-stream-client";

const USER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const HOST_ID = "0b6f3a52-8c1d-4e5a-9a77-3f2d1c9e4b10";
const SIGN_IN = "person-sign-in";
const METHOD = "git.subscribeStatus";
const CONSUMERS = 6;

/**
 * A local host that invites the owner's sign-in on the tokenless probe and
 * acknowledges every other open with a manifest that withholds every method.
 * It answers after the open is written, never inside the write.
 */
function hostWithholdingEveryMethod(): {
  readonly factory: IStreamWebSocketFactory;
  readonly opens: string[];
} {
  const opens: string[] = [];
  class Socket extends StubStreamWebSocket {
    override send(data: string | Uint8Array): void {
      super.send(data);
      if (typeof data !== "string" || this.textSent.length !== 1) return;
      const open = JSON.parse(data) as { token: string };
      opens.push(open.token);
      queueMicrotask(() =>
        this.fireText(
          open.token === NO_HOST_TOKEN_PROBE
            ? {
                kind: "fatalError",
                details: {
                  code: "UNAUTHORIZED",
                  reason: "current-host-refusal",
                  doorReason: "owner_sign_in",
                  retryable: false,
                  incompatibleMethods: null,
                  upgradeGuidance: null,
                },
              }
            : { kind: "openAck", manifest: {}, capabilities: [] },
        ),
      );
    }
  }
  return {
    opens,
    factory: {
      create() {
        const socket = new Socket();
        queueMicrotask(() => socket.fireOpen());
        return socket;
      },
    },
  };
}

/**
 * Opens made over a simulated minute by consumers gated as the app's hooks
 * are: each subscribes while the client does not know the method to be
 * unsupported, and looks again when that changes or its session ends.
 */
async function opensOverAMinute(held: HostToken | null): Promise<string[]> {
  const hosts = createReleasedHostMemory();
  hosts.observeInstance(HOST_ID, "4242");
  const source = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: () => Promise.resolve({ kind: "unavailable", detail: "network" }),
    signIn: (userId) => (userId === USER_ID ? "sign-in-jwt" : null),
    now: () => Date.now(),
  });
  if (held !== null)
    await source.adopt(USER_ID, HOST_ID, held, source.era(USER_ID), () => true);
  const tracked = trackHostTokenMints(source, hosts);
  const signIn = new MutableBearerLease(SIGN_IN, USER_ID);
  const { factory, opens } = hostWithholdingEveryMethod();
  const client = new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => ({ ...mockLocalHostEntry, hostId: HOST_ID }),
    hostId: HOST_ID,
    bearer: hostTokenBearer(
      tracked,
      () => signIn,
      HOST_ID,
      () => undefined,
    ),
    ...hostTokenStreamAuth(
      {
        tokens: tracked,
        hosts,
        currentUserId: () => USER_ID,
        hostId: HOST_ID,
        signInRecovery: null,
        onState: () => undefined,
        now: Date.now,
      },
      null,
    ),
    userId: USER_ID,
    releasedSignOn: releasedSignOnForLocalRow(
      () => ({ owner: { kind: "user", id: USER_ID }, sandbox: null }),
      HOST_ID,
      USER_ID,
      () => signIn,
      null,
      tracked,
      hosts,
    ),
    clock: null,
    hostCredentialMint: () => Promise.resolve({ kind: "unavailable" }),
    onHostCredentialState: () => undefined,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: factory,
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
  const live = new Set<{ close: () => void }>();
  const consume = (index: number): void => {
    if (client.getMethodSupport(METHOD) === "unsupported") return;
    const session = client.subscribe(METHOD, {
      hostId: HOST_ID,
      runningDir: `/repo-${index}`,
      ignoreWhitespace: false,
      freshNonce: null,
    });
    live.add(session);
    session.onStatusChange((status) => {
      if (status !== "closed") return;
      live.delete(session);
      queueMicrotask(() => consume(index));
    });
  };
  const consumeAll = (): void => {
    for (let index = 0; index < CONSUMERS; index += 1) consume(index);
  };
  consumeAll();
  client.subscribeMethodSupport(consumeAll);
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    return opens;
  } finally {
    for (const session of live) session.close();
    client.close("test-done");
  }
}

describe("consumers of methods the host withholds, while authn is unreachable", () => {
  beforeEach(() => {
    resetNegotiatedStreamVersions();
    resetNegotiatedManifests();
    resetStreamMethodSupportMemo();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens each consumer once with the probe and once with the sign-in, then stays quiet", async () => {
    const opens = await opensOverAMinute(null);
    expect(opens.filter((token) => token === NO_HOST_TOKEN_PROBE)).toHaveLength(
      CONSUMERS,
    );
    expect(opens.filter((token) => token === SIGN_IN)).toHaveLength(CONSUMERS);
    expect(opens).toHaveLength(2 * CONSUMERS);
  });

  it("opens each consumer once with the host-only token it holds, then stays quiet", async () => {
    const opens = await opensOverAMinute({
      token: "held-host-token",
      expiresAtMs: Date.now() + 3_600_000,
    });
    expect(opens).toEqual(
      Array.from({ length: CONSUMERS }, () => "held-host-token"),
    );
  });
});
