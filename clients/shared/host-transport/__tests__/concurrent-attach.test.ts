import { afterEach, expect, it, vi } from "vitest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  QosClass,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
} from "@traycer/protocol/host-transport/mux";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import { MutableBearerLease } from "../../auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "../../auth/host-token-source";
import { readAccessTokenExpiryMs } from "../../auth/jwt-exp";
import type { HostToken } from "../../auth/host-token-store";
import { NO_TRANSPORT_EVIDENCE } from "../../host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "../../test-fixtures/client-identity";
import { unsignedJwt } from "../../test-fixtures/unsigned-jwt";
import { retireAllRemoteSessions } from "../remote/active-remote-sessions";
import { createRemoteHostTransport } from "../remote/create-remote-transport";
import { FakeRelayHost } from "../remote/__tests__/fake-relay-host";
import { NoiseChannel } from "../remote/noise-channel";
import { stagingKeepsUpdate } from "./released-host-credential-order";

const userId = "fixture-user";
const hostId = "fixture-host";
const epoch = 1_800_000_000;
const wait = { timeout: 3_000, interval: 10 };

function hostToken(
  sharingGeneration: number,
  iat: number,
  exp: number,
  jti: string,
): HostToken {
  return {
    token: unsignedJwt({ sharingGeneration, tokenVersion: 1, iat, exp, jti }),
    expiresAtMs: exp * 1000,
  };
}

function fixture(renewed: HostToken) {
  let latestSignIn = "fixture-sign-in-before";
  const lease = new MutableBearerLease(latestSignIn, userId);
  const hostTokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: () => Promise.resolve({ kind: "ok", token: renewed }),
    signIn: () => latestSignIn,
    now: Date.now,
  });
  const peer = new FakeRelayHost();
  peer.floorRpcManifest = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  ).manifest;
  peer.streamManifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  peer.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
  const relayGrants: string[] = [];
  const transport = createRemoteHostTransport({
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: null,
    hostId,
    userId,
    relayAttachUrl: "wss://relay.test/attach",
    authnBaseUrl: "https://authn.test",
    hostPublicKey: Buffer.from(peer.hostStaticPublicKey).toString("hex"),
    hostPqPublicKey: peer.hostPqPublicKeyWire,
    onHostPqKeyDigest: () => undefined,
    bearer: () => lease,
    hostTokens,
    door: null,
    showsNobodySignedIn: false,
    onState: () => undefined,
    cloudAuthorized: () => true,
    auth: null,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: {
      create: (url, priority) => {
        relayGrants.push(new URL(url).searchParams.get("grant") ?? "");
        return peer.factory.create(url, priority);
      },
    },
    requestId: () => "fixture-request",
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    proactiveWakeEligible: false,
  });
  if (transport === null) throw new Error("transport did not build");
  return {
    hostTokens,
    peer,
    relayGrants,
    transport,
    reflectRefresh: () => {
      latestSignIn = "fixture-sign-in-after";
      lease.rotate(latestSignIn);
    },
    adoptRenewed: () =>
      hostTokens.adopt(
        userId,
        hostId,
        renewed,
        hostTokens.era(userId),
        () => true,
      ),
  };
}

function answer(pass: string, token: HostToken): Response {
  return Response.json({
    grant: pass,
    role: "client",
    expires_in: 300,
    session_grant: token.token,
    session_grant_expires_in: 300,
  });
}

afterEach(() => {
  retireAllRemoteSessions();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([1, 0])(
  "streams through the old sign-in expiry with an issue-time delta of %s",
  async (delta) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(epoch * 1000);
    const short = hostToken(2, epoch + delta, epoch + 240, "outgoing");
    const longer = hostToken(2, epoch, epoch + 600, "renewal");
    const fresh = hostToken(2, epoch + 2, epoch + 600, "fresh-pair");
    const test = fixture(longer);
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const mints: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((_url, init) => {
        mints.push(new Headers(init?.headers).get("Authorization"));
        if (mints.length !== 1)
          return Promise.resolve(answer("fresh-pass", fresh));
        started.resolve();
        return response.promise;
      }),
    );
    const stream = test.transport.streamClient.subscribe(
      "host.hostInventory.subscribe",
      {},
    );
    const packets: unknown[] = [];
    stream.onServerFrame((frame) => packets.push(frame.fetchedAtMs));
    try {
      await started.promise;
      test.reflectRefresh();
      expect((await test.hostTokens.renew(userId, [hostId])).kind).toBe(
        "renewed",
      );
      expect(test.hostTokens.current(userId, hostId)?.token).toBe(longer.token);
      response.resolve(answer("outgoing-pass", short));
      await vi.waitFor(
        () => expect(test.peer.subscribeStreamIds).toHaveLength(1),
        wait,
      );
      const streamId = test.peer.subscribeStreamIds[0];
      if (streamId === undefined) throw new Error("stream not subscribed");
      const sendSnapshot = async () => {
        let held = test.peer.openGrants[0] ?? "";
        for (const update of test.peer.credentialUpdates) {
          if (update !== null && typeof update === "object") {
            const token: unknown = Reflect.get(update, "bearer");
            if (typeof token === "string" && stagingKeepsUpdate(token, held))
              held = token;
          }
        }
        const exp = readAccessTokenExpiryMs(held);
        if (exp === null || exp <= Date.now()) {
          await test.peer.sendSessionFatal({
            code: "UNAUTHORIZED",
            doorReason: "token_expired",
            reason: "fixture expiry",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          });
          return false;
        }
        await test.peer.sendStreamFrame(
          streamId,
          {
            kind: "snapshot",
            hasBinaryPayload: false,
            hosts: [],
            fetchedAtMs: Date.now(),
            stale: false,
          },
          null,
          QosClass.INTERACTIVE,
        );
        return true;
      };
      expect(await sendSnapshot()).toBe(true);
      await vi.waitFor(() => expect(packets).toEqual([epoch * 1000]), wait);
      now.mockReturnValue((epoch + 241) * 1000);
      expect(await sendSnapshot()).toBe(true);
      await vi.waitFor(
        () => expect(packets).toEqual([epoch * 1000, (epoch + 241) * 1000]),
        wait,
      );
      expect(test.peer.openGrants).toEqual([fresh.token]);
      expect(test.relayGrants).toEqual(["fresh-pass"]);
      expect(test.peer.subscribeStreamIds).toEqual([streamId]);
      expect(mints).toEqual([
        "Bearer fixture-sign-in-before",
        "Bearer fixture-sign-in-after",
      ]);
      expect(test.peer.errors).toEqual([]);
    } finally {
      stream.close();
      test.transport.session.close();
    }
  },
);

it("keeps a sealed obsolete-generation OPEN off the wire after claim adoption", async () => {
  vi.spyOn(Date, "now").mockReturnValue(epoch * 1000);
  const old = hostToken(2, epoch, epoch + 260, "old-owner");
  const newer = hostToken(3, epoch + 1, epoch + 300, "held-new-owner");
  const fresh = hostToken(3, epoch + 2, epoch + 300, "new-attach");
  const test = fixture(newer);
  const encrypt = NoiseChannel.prototype.encrypt;
  const sealed = Promise.withResolvers<void>();
  vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
    async function (this: NoiseChannel, frame) {
      const result = await encrypt.call(this, frame);
      const adopted = await test.adoptRenewed();
      if (!adopted) throw new Error("new generation was not adopted");
      sealed.resolve();
      return result;
    },
  );
  let mints = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() =>
      Promise.resolve(
        ++mints === 1
          ? answer("old-owner-pass", old)
          : answer("new-owner-pass", fresh),
      ),
    ),
  );
  test.peer.decideOpen = (grant) =>
    grant === old.token
      ? {
          kind: "fatal",
          details: {
            code: "UNAUTHORIZED",
            reason: "fixture obsolete owner",
            doorReason: "not_admitted",
            retryable: false,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        }
      : { kind: "ack" };
  try {
    test.transport.session.start();
    await sealed.promise;
    await test.peer.waitForOpenCount(1);
    expect(test.peer.openGrants).toEqual([fresh.token]);
    expect(test.relayGrants).toEqual(["old-owner-pass", "new-owner-pass"]);
    expect(test.peer.errors).toEqual([]);
  } finally {
    test.transport.session.close();
  }
});
