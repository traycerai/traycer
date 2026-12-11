import {
  NO_TRANSPORT_EVIDENCE,
  type TransportEvidenceReporter,
} from "@traycer-clients/shared/host-selection/transport-evidence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  NOISE_V1_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE0_BYTES,
} from "@traycer/protocol/crypto/noise";
import { RELAY_DIAL_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
} from "../../../auth/host-token-source";
import {
  applyHostKeyPins,
  clearHostKeyPinStore,
  installHostKeyPinStore,
  type HostKeyPinStore,
} from "../../../host-client/host-key-pin";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import { createRemoteHostTransport } from "../create-remote-transport";
import { FakeRelayHost } from "./fake-relay-host";

/**
 * What the opener dials, by what the directory entry gives it and what build
 * answers: hybrid exactly when it holds K, NK otherwise.
 */

const rpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});
const streamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({});

const WAIT = { timeout: 10_000, interval: 20 } as const;
const TEST_BUDGET_MS = 15_000;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

interface TransportInput {
  readonly relay: FakeRelayHost;
  readonly hostId: string;
  readonly hostPqPublicKey: string | null;
  readonly evidence: TransportEvidenceReporter;
  readonly mintSignal: AbortSignal;
}

function transportInput(
  relay: FakeRelayHost,
  hostId: string,
  hostPqPublicKey: string | null,
): TransportInput {
  return {
    relay,
    hostId,
    hostPqPublicKey,
    evidence: NO_TRANSPORT_EVIDENCE,
    mintSignal: new AbortController().signal,
  };
}

function buildTransport(input: TransportInput) {
  const { relay, hostId, hostPqPublicKey, evidence, mintSignal } = input;
  return createRemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >({
    clientIdentity: TEST_CLIENT_IDENTITY,
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: null,
    hostId,
    userId: "user-pq-interplay",
    relayAttachUrl: "wss://relay.invalid/attach",
    authnBaseUrl: "https://authn.invalid",
    hostPublicKey: toHex(relay.hostStaticPublicKey),
    hostPqPublicKey,
    bearer: () => ({
      getBearerToken: () => "bearer-token",
      identity: { userId: "user-pq-interplay" },
    }),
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
    rpcRegistry,
    streamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => "req-pq-interplay",
    proactiveWakeEligible: true,
    evidence,
    mintSignal,
  });
}

function openTransport(input: TransportInput) {
  const built = buildTransport(input);
  if (built === null) throw new Error("expected a built transport");
  return built;
}

function grantResponse(): Response {
  return new Response(
    JSON.stringify({
      grant: "jws-pq-interplay",
      role: "client",
      expires_in: 120,
      session_grant: "host-token-pq-interplay",
      session_grant_expires_in: 120,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function stubGrantMint(answer: () => Promise<Response>) {
  const fetchMock = vi.fn<typeof fetch>(answer);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function resetSharedState(): void {
  retireAllRemoteSessions();
  clearHostKeyPinStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

describe("createRemoteHostTransport old and new handshakes", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubGrantMint(() => Promise.resolve(grantResponse()));
  });

  afterEach(resetSharedState);

  it.each([
    {
      pairing: "an entry with K and a host that answers both",
      hostId: "host-keyed-new",
      releasedResponder: false,
      givesK: true,
      message0Bytes: NOISE_V2_MESSAGE0_BYTES,
      suite: NOISE_SUITE_V2,
    },
    {
      pairing: "an entry without K and a host that answers both",
      hostId: "host-keyless-new",
      releasedResponder: false,
      givesK: false,
      message0Bytes: NOISE_V1_MESSAGE0_BYTES,
      suite: NOISE_SUITE_V1,
    },
    {
      pairing: "an entry without K and a released host",
      hostId: "host-keyless-released",
      releasedResponder: true,
      givesK: false,
      message0Bytes: NOISE_V1_MESSAGE0_BYTES,
      suite: NOISE_SUITE_V1,
    },
  ])(
    "opens a session for $pairing",
    async ({ hostId, releasedResponder, givesK, message0Bytes, suite }) => {
      const relay = new FakeRelayHost();
      relay.releasedResponder = releasedResponder;
      const { session } = openTransport(
        transportInput(
          relay,
          hostId,
          givesK ? relay.hostPqPublicKeyWire : null,
        ),
      );

      session.start();

      await vi.waitFor(() => {
        expect(session.isReady()).toBe(true);
      }, WAIT);
      expect(session.noiseSuite()).toBe(suite);
      expect(relay.firstMessageLengths).toEqual([message0Bytes]);
      expect(relay.errors).toEqual([]);
    },
    TEST_BUDGET_MS,
  );

  it(
    "never falls back to NK when the host cannot answer the hybrid handshake",
    async () => {
      const relay = new FakeRelayHost();
      relay.releasedResponder = true;
      const { session } = openTransport(
        transportInput(relay, "host-keyed-released", relay.hostPqPublicKeyWire),
      );

      session.start();

      // Past the first failure: the redial is the one a fallback would use.
      await vi.waitFor(() => {
        expect(relay.firstMessageLengths.length).toBeGreaterThanOrEqual(2);
      }, WAIT);
      expect(new Set(relay.firstMessageLengths)).toEqual(
        new Set([NOISE_V2_MESSAGE0_BYTES]),
      );
      expect(session.isReady()).toBe(false);
      expect(session.noiseSuite()).toBeNull();
    },
    TEST_BUDGET_MS,
  );
});

function keyedRow(relay: FakeRelayHost, hostId: string): HostListItem {
  return {
    hostId,
    publicKey: toHex(relay.hostStaticPublicKey),
    pqPublicKey: relay.hostPqPublicKeyWire,
    displayName: null,
    platform: null,
    kind: "personal",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
  };
}

/** An evidence reporter that records every dial outcome it is told. */
function recordDialOutcomes() {
  const outcomes: string[] = [];
  const evidence: TransportEvidenceReporter = {
    ...NO_TRANSPORT_EVIDENCE,
    reportDialSuccess: () => outcomes.push("success"),
    reportDialRefusal: () => outcomes.push("refusal"),
    reportDialHostAbsent: () => outcomes.push("host-absent"),
    reportDialTimeout: () => outcomes.push("timeout"),
    reportDialIndeterminate: () => outcomes.push("indeterminate"),
  };
  return { evidence, outcomes };
}

function installStore(
  relay: FakeRelayHost,
  pq: Pick<HostKeyPinStore, "read" | "readPq" | "pinPq">,
) {
  const staticKey = toHex(relay.hostStaticPublicKey);
  const onMismatch = vi.fn();
  installHostKeyPinStore({
    store: {
      read: pq.read,
      pin: () => Promise.resolve(staticKey),
      readPq: pq.readPq,
      pinPq: pq.pinPq,
      describeLocation: () => "test",
    },
    onMismatch,
    onPinWriteFailed: () => undefined,
  });
  return onMismatch;
}

describe("a local K check that ends an attempt before it dials", () => {
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
  });

  afterEach(resetSharedState);

  it.each(["mismatch", "timeout", "cancellation"] as const)(
    "mints nothing, dials nothing and reports no outcome when the first stored-K read ends in %s",
    async (outcome) => {
      const relay = new FakeRelayHost();
      const fetchMock = stubGrantMint(() => Promise.resolve(grantResponse()));
      const stored = Promise.withResolvers<string | null>();
      const readStarted = Promise.withResolvers<void>();
      const onMismatch = installStore(relay, {
        read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
        readPq: () => {
          readStarted.resolve();
          return stored.promise;
        },
        pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
      });
      const hostId = `host-pending-read-${outcome}`;
      const { evidence, outcomes } = recordDialOutcomes();
      const cancelled = new AbortController();
      vi.useFakeTimers();
      const admission = applyHostKeyPins([keyedRow(relay, hostId)]);
      await readStarted.promise;
      const { session } = openTransport({
        ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
        evidence,
        mintSignal: cancelled.signal,
      });

      session.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).not.toHaveBeenCalled();
      if (outcome === "mismatch") {
        stored.resolve(pqKeyWire("stored-before-this-launch"));
        await expect(admission).resolves.toEqual([]);
        expect(onMismatch).toHaveBeenCalledTimes(1);
      }
      if (outcome === "timeout") {
        await vi.advanceTimersByTimeAsync(RELAY_DIAL_TIMEOUT_MS);
      }
      if (outcome === "cancellation") cancelled.abort();

      // A mismatch closes the session on the losing K before the grant provider
      // resumes; otherwise the provider's own answer ends the attempt.
      await vi.waitFor(() => {
        if (outcome === "mismatch") expect(session.isClosed()).toBe(true);
        else {
          expect(warnings.join("\n")).toContain("host identity unavailable");
        }
      });
      await settleNoise();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(relay.attachGrants).toEqual([]);
      expect(outcomes).toEqual([]);
      expect(session.terminalFatal()).toBeNull();
    },
  );

  it("opens no socket when the key stops being admitted while the grant is minted", async () => {
    const relay = new FakeRelayHost();
    const mint = Promise.withResolvers<Response>();
    const fetchMock = stubGrantMint(() => mint.promise);
    let storedStaticKey = toHex(relay.hostStaticPublicKey);
    installStore(relay, {
      read: () => Promise.resolve(storedStaticKey),
      readPq: () => Promise.resolve(null),
      pinPq: (_hostId, _publicKey, key) => Promise.resolve(key),
    });
    const hostId = "host-gate-lost-during-mint";
    const { evidence, outcomes } = recordDialOutcomes();
    const { session } = openTransport({
      ...transportInput(relay, hostId, relay.hostPqPublicKeyWire),
      evidence,
    });
    session.start();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }, WAIT);

    // A registry read now disagrees with the stored S: it refuses the host
    // without closing anything, so only the check after the mint can stop it.
    storedStaticKey = "cd".repeat(32);
    await expect(applyHostKeyPins([keyedRow(relay, hostId)])).resolves.toEqual(
      [],
    );
    expect(session.isClosed()).toBe(false);
    mint.resolve(grantResponse());

    await vi.waitFor(() => {
      expect(warnings.join("\n")).toContain("host identity unavailable");
    }, WAIT);
    expect(relay.attachGrants).toEqual([]);
    expect(outcomes).toEqual([]);
    expect(session.isClosed()).toBe(false);
  });
});

describe("a first K write that loses to another stored K", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    countWebCrypto();
  });

  afterEach(resetSharedState);

  async function admitWithPendingWrite(relay: FakeRelayHost, hostId: string) {
    const write = Promise.withResolvers<string>();
    const writeStarted = Promise.withResolvers<void>();
    installStore(relay, {
      read: () => Promise.resolve(toHex(relay.hostStaticPublicKey)),
      readPq: () => Promise.resolve(null),
      pinPq: () => {
        writeStarted.resolve();
        return write.promise;
      },
    });
    await applyHostKeyPins([keyedRow(relay, hostId)]);
    await writeStarted.promise;
    return () => write.resolve(pqKeyWire("another-process"));
  }

  it("closes a ready session and refuses to build another", async () => {
    const relay = new FakeRelayHost();
    stubGrantMint(() => Promise.resolve(grantResponse()));
    const hostId = "host-write-lost-ready";
    const loseWrite = await admitWithPendingWrite(relay, hostId);
    const input = transportInput(relay, hostId, relay.hostPqPublicKeyWire);
    const { session } = openTransport(input);
    session.start();
    await vi.waitFor(() => {
      expect(session.isReady()).toBe(true);
    }, WAIT);

    loseWrite();

    await vi.waitFor(() => {
      expect(session.isClosed()).toBe(true);
    }, WAIT);
    expect(buildTransport(input)).toBeNull();
    expect(relay.attachGrants).toHaveLength(1);
  });

  it("closes a session still waiting for its grant, which never dials", async () => {
    const relay = new FakeRelayHost();
    const mint = Promise.withResolvers<Response>();
    const fetchMock = stubGrantMint(() => mint.promise);
    const hostId = "host-write-lost-pending";
    const loseWrite = await admitWithPendingWrite(relay, hostId);
    const { session } = openTransport(
      transportInput(relay, hostId, relay.hostPqPublicKeyWire),
    );
    session.start();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }, WAIT);

    loseWrite();
    await vi.waitFor(() => {
      expect(session.isClosed()).toBe(true);
    }, WAIT);
    const answer = grantResponse();
    const read = vi.spyOn(answer, "json");
    mint.resolve(answer);
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    }, WAIT);
    await settleNoise();

    expect(relay.attachGrants).toEqual([]);
    expect(relay.firstMessageLengths).toEqual([]);
  });
});
