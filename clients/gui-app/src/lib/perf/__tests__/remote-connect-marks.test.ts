import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  QosClass,
  SESSION_CAPABILITY_RESUME,
} from "@traycer/protocol/host-transport/mux";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import {
  noteRemoteDial,
  noteRemoteTraffic,
  type RemoteTraffic,
  type RemoteDialStep,
} from "@traycer/protocol/host-transport/remote/dial-timing";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { createRemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import type { RelayPassMintOutcome } from "@traycer-clients/shared/host-transport/remote/grant-client";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { cursorStreamRegistry } from "@traycer-clients/shared/host-transport/remote/__tests__/cursor-stream-registry";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { z } from "zod";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { refreshDirectoryPaced } from "@/lib/host/paced-directory-refresh";
import { appLogger } from "@/lib/logger";
import {
  askListing,
  installRemoteDialMarks,
  resetRemoteDialMarksForTests,
} from "@/lib/perf/remote-connect-marks";

type RemoteTransportOptions = Parameters<
  typeof createRemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >
>[0];

const HOST_ID = "remote-marks-host";

const grantPost = vi.hoisted(() => ({
  answer: null as Promise<RelayPassMintOutcome> | null,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote/grant-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/grant-client")
      >();
    return {
      ...actual,
      mintRelayPassWithHostTokenViaHttp: (
        ...args: Parameters<typeof actual.mintRelayPassWithHostTokenViaHttp>
      ) =>
        grantPost.answer ?? actual.mintRelayPassWithHostTokenViaHttp(...args),
    };
  },
);

const statusRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({
  "host.status": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "host.status",
            schemaVersion: { major: 1, minor: 0 } as const,
            requestSchema: z.object({}),
            responseSchema: z.object({ ready: z.boolean() }),
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
});

let now = 0;
let info: MockInstance<typeof appLogger.info>;

function lines(label: string): unknown[] {
  return info.mock.calls
    .filter(([message]) => message === label)
    .map(([, fields]) => fields);
}

function newDirectory(
  remoteFetcher: () => Promise<{
    readonly kind: "hosts";
    readonly entries: HostDirectoryEntry[];
  }>,
): HostDirectoryService {
  return new HostDirectoryService({
    authContextId: () => "user-marks",
    credentialGeneration: null,
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
    localHostIdSeeder: null,
    onRegistryPollTick: null,
    remoteFetcher,
  });
}

function newTransport(
  relay: FakeRelayHost,
  sendGrant: RemoteTransportOptions["sendGrant"],
) {
  relay.streamManifest = buildStreamManifest(
    cursorStreamRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  let requests = 0;
  const transport = createRemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >({
    clientIdentity: TEST_CLIENT_IDENTITY,
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: null,
    registration: undefined,
    hostId: HOST_ID,
    userId: "user-marks",
    relayAttachUrl: "wss://relay.invalid/attach",
    authnBaseUrl: "https://authn.invalid",
    hostPublicKey: Buffer.from(relay.hostStaticPublicKey).toString("hex"),
    hostPqPublicKey: relay.hostPqPublicKeyWire,
    bearer: () => ({
      getBearerToken: () => "sign-in-token",
      identity: { userId: "user-marks" },
    }),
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
    auth: { revalidateForReconnect: () => Promise.resolve("rotated") },
    clock: null,
    rpcRegistry: statusRegistry,
    streamRegistry: cursorStreamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `req-${(requests += 1)}`,
    proactiveWakeEligible: true,
    evidence: NO_TRANSPORT_EVIDENCE,
    sendGrant,
  });
  if (transport === null) throw new Error("expected a built transport");
  return transport;
}

beforeEach(() => {
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  info = vi.spyOn(appLogger, "info");
});

afterEach(() => {
  resetRemoteDialMarksForTests();
  retireAllRemoteSessions();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("[remote-listed]", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  it("marks a computer once each time a listing first shows it dialable, with who asked", async () => {
    const dialable = { ...mockRemoteHostEntry, hostId: HOST_ID };
    let entries: HostDirectoryEntry[] = [{ ...dialable, websocketUrl: null }];
    const directory = newDirectory(() => {
      now += 40;
      return Promise.resolve({ kind: "hosts", entries });
    });
    await directory.start();
    vi.advanceTimersByTime(0);
    expect(lines("[remote-listed]")).toEqual([]);

    entries = [dialable];
    now = 1_000;
    await askListing("registration", () => directory.refresh());
    now = 2_000;
    await directory.refresh();
    vi.advanceTimersByTime(0);

    expect(lines("[remote-listed]")).toEqual([
      {
        hostId: HOST_ID,
        listedDialableMs: 1_040,
        listedBy: "registration",
        listingReadMs: 40,
      },
    ]);
    directory.dispose();
  });

  it("names a send's own read for its missing row an arrival, not a push", async () => {
    let entries: HostDirectoryEntry[] = [];
    const directory = newDirectory(() =>
      Promise.resolve({ kind: "hosts", entries }),
    );
    await directory.start();
    entries = [{ ...mockRemoteHostEntry, hostId: HOST_ID }];
    await directory.refresh({ missing: () => false });
    vi.advanceTimersByTime(0);

    expect(lines("[remote-listed]")).toEqual([
      expect.objectContaining({ hostId: HOST_ID, listedBy: "arrival" }),
    ]);
    directory.dispose();
  });

  it("keeps the first asker's name through the paced refresh it calls", async () => {
    let entries: HostDirectoryEntry[] = [];
    const directory = newDirectory(() =>
      Promise.resolve({ kind: "hosts", entries }),
    );
    await directory.start();
    entries = [{ ...mockRemoteHostEntry, hostId: HOST_ID }];
    expect(
      askListing("registration", () =>
        refreshDirectoryPaced(directory, 10_000),
      ),
    ).toBe(true);
    await directory.refresh();
    vi.advanceTimersByTime(0);

    expect(lines("[remote-listed]")).toEqual([
      expect.objectContaining({ listedBy: "registration" }),
    ]);
    directory.dispose();
  });
});

describe("[remote-dial]", () => {
  const session = {};
  const writes: Array<() => void> = [];
  beforeEach(() => {
    writes.length = 0;
    vi.stubGlobal("scheduler", {
      postTask: (write: () => void) => writes.push(write),
    });
  });

  function flushTraffic(): void {
    for (const write of writes.splice(0)) write();
  }

  function traffic(ms: number, kind: RemoteTraffic, streamId: number): void {
    now = ms;
    noteRemoteTraffic(session, HOST_ID, kind, streamId);
  }

  function setupRelay(grantMs: number): FakeRelayHost {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    countWebCrypto();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => {
        now += grantMs;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              grant: "relay-pass",
              role: "client",
              expires_in: 300,
              session_grant: "host-token",
              session_grant_expires_in: 3_600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }),
    );
    installRemoteDialMarks();
    const relay = new FakeRelayHost();
    relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
    return relay;
  }

  it.each(["fresh", "same"] as const)(
    "tracks the first subscription across a claim (%s session id)",
    async (reply) => {
      const relay = setupRelay(0);
      relay.claimReply = reply;
      relay.openAckCapabilities = [SESSION_CAPABILITY_RESUME];
      const transport = newTransport(relay, undefined);
      now = 100;
      const stream = transport.session.subscribe("cursor.subscribe", {
        cursor: null,
      });
      const frame = vi.fn();
      stream.onServerFrame(frame);
      await settleNoise();
      vi.advanceTimersByTime(0);
      expect(relay.subscribeStreamIds).toHaveLength(1);
      expect(lines("[remote-dial]")).toHaveLength(1);

      now = 500;
      relay.dropCurrentConnection();
      await vi.advanceTimersByTimeAsync(2_000);
      await settleNoise();
      vi.advanceTimersByTime(0);
      expect(relay.errors).toEqual([]);
      expect(relay.claims).toEqual(["1:test-key"]);
      const fresh = reply === "fresh";
      expect(relay.subscribeStreamIds).toHaveLength(fresh ? 2 : 1);
      const id = relay.subscribeStreamIds.at(-1);
      if (id === undefined) throw new Error("missing subscription");
      now = 600;
      await relay.sendStreamFrame(
        id,
        { kind: "snapshot", hasBinaryPayload: false },
        null,
        QosClass.INTERACTIVE,
      );
      await settleNoise();
      expect(frame).toHaveBeenCalledOnce();
      flushTraffic();
      transport.session.close();
      await settleNoise();
      vi.advanceTimersByTime(0);
      const written = lines("[remote-dial]");
      expect(written).toHaveLength(fresh ? 2 : 1);
      expect(written[0]).toMatchObject({ dial: 1, dialStartMs: 100 });
      if (fresh) {
        expect(written[1]).toMatchObject({
          dial: 2,
          dialStartMs: 500,
          ready_ms: 0,
          grant_ms: null,
          adopt_ms: null,
          relay_attach_ms: null,
        });
      }
      expect(lines("[remote-subscribe]")).toEqual([
        {
          hostId: HOST_ID,
          dial: fresh ? 2 : 1,
          sentMs: fresh ? 500 : 100,
          answerMs: 600,
        },
      ]);
    },
  );

  it.each(["request", "subscribe"])(
    "times the first %s at socket handoff after a local refusal",
    async (kind) => {
      const relay = setupRelay(30);
      const transport = newTransport(relay, undefined);
      now = 500;
      const status = (requiresKey: boolean) =>
        transport.session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          undefined,
          requiresKey,
          null,
        );
      // The relay has no key support. Negotiation succeeds, but this replay
      // is refused locally before any request can leave.
      await expect(status(true)).rejects.toMatchObject({
        name: "IdempotencyKeyUnsupportedError",
      });
      expect(relay.unaryRequests).toHaveLength(0);
      now = 570;
      if (kind === "request") {
        const answer = status(false);
        now = 590;
        await answer;
        expect(relay.unaryRequests).toHaveLength(1);
      } else {
        relay.subscribeAnswer = { kind: "snapshot", hasBinaryPayload: false };
        const stream = transport.session.subscribe("cursor.subscribe", {
          cursor: null,
        });
        const frame = vi.fn();
        stream.onServerFrame(frame);
        now = 590;
        await settleNoise();
        expect(frame).toHaveBeenCalledTimes(1);
      }
      // Nothing is written while the first answer is being handled.
      expect(lines("[remote-dial]")).toEqual([]);
      await vi.advanceTimersByTimeAsync(0);

      const written = lines("[remote-dial]");
      expect(written).toHaveLength(1);
      expect(written[0]).toStrictEqual({
        hostId: HOST_ID,
        dial: 1,
        dialStartMs: 500,
        ready_ms: 30,
        grant_ms: 30,
        adopt_ms: 0,
        relay_attach_ms: 0,
        parked_ms: null,
        peer_ms: 0,
        open_ms: 0,
      });
      const label = `[remote-${kind}]`;
      expect(lines(label)).toEqual([]);
      flushTraffic();
      expect(lines(label)).toStrictEqual([
        { hostId: HOST_ID, dial: 1, sentMs: 590, answerMs: 590 },
      ]);
      transport.session.close();
      retireAllRemoteSessions();
      await settleNoise();
    },
  );

  it("sums the wait for an absent computer into one dial, and counts the next connect", () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    installRemoteDialMarks();
    const at = (ms: number, step: RemoteDialStep) => {
      now = ms;
      noteRemoteDial(session, HOST_ID, step);
    };
    at(10, "dial");
    at(11, "grant-post");
    at(13, "grant-answer");
    at(14, "adopt");
    at(17, "adopted");
    at(20, "socket");
    at(30, "attached");
    at(35, "parked");
    at(135, "dial");
    at(140, "socket");
    at(150, "attached");
    at(180, "opening");
    at(200, "ready");
    traffic(210, "request", 1);
    traffic(260, "answer", 1);
    traffic(300, "request", 3);
    at(400, "dial");
    at(410, "closed");
    vi.advanceTimersByTime(0);

    expect(lines("[remote-dial]")).toEqual([
      expect.objectContaining({
        dial: 1,
        dialStartMs: 10,
        ready_ms: 190,
        grant_ms: null,
        adopt_ms: null,
        relay_attach_ms: 10,
        parked_ms: 100,
        peer_ms: 30,
        open_ms: 20,
      }),
      expect.objectContaining({
        dial: 2,
        dialStartMs: 400,
        open_ms: null,
        ready_ms: null,
      }),
    ]);
    flushTraffic();
    expect(lines("[remote-request]")).toEqual([
      { hostId: HOST_ID, dial: 1, sentMs: 210, answerMs: 260 },
    ]);
  });

  it("says how long a connect that only ever waited was parked", () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    installRemoteDialMarks();
    noteRemoteDial(session, HOST_ID, "dial");
    now = 20;
    noteRemoteDial(session, HOST_ID, "parked");
    now = 320;
    noteRemoteDial(session, HOST_ID, "closed");
    vi.advanceTimersByTime(0);

    expect(lines("[remote-dial]")).toEqual([
      expect.objectContaining({ parked_ms: 300 }),
    ]);
  });

  it("separates overlapping sessions for one computer and retires each line once", () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    installRemoteDialMarks();
    const other = {};
    noteRemoteDial(session, HOST_ID, "dial");
    now = 10;
    noteRemoteDial(other, HOST_ID, "dial");
    now = 20;
    noteRemoteDial(other, HOST_ID, "closed");
    noteRemoteDial(other, HOST_ID, "closed");
    now = 30;
    noteRemoteDial(session, HOST_ID, "ready");
    traffic(30, "request", 3);
    traffic(40, "answer", 3);
    noteRemoteDial(session, HOST_ID, "closed");
    vi.advanceTimersByTime(0);
    expect(lines("[remote-dial]")).toEqual([
      expect.objectContaining({
        dial: 2,
        dialStartMs: 10,
        ready_ms: null,
      }),
      expect.objectContaining({
        dial: 1,
        dialStartMs: 0,
        ready_ms: 30,
      }),
    ]);
    flushTraffic();
    expect(lines("[remote-request]")).toEqual([
      { hostId: HOST_ID, dial: 1, sentMs: 30, answerMs: 40 },
    ]);
  });

  it("returns the grant promise without registering another reaction", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    countWebCrypto();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const request = Promise.withResolvers<RelayPassMintOutcome>();
    const reaction = vi.spyOn(request.promise, "then");
    grantPost.answer = request.promise;
    onTestFinished(() => {
      grantPost.answer = null;
    });
    const posted: Promise<RelayPassMintOutcome>[] = [];
    const relay = new FakeRelayHost();
    const transport = newTransport(relay, (token, send) => {
      const answer = send(token);
      posted.push(answer);
      return answer;
    });
    const answer = transport.session.sendUnary(
      "host.status",
      {},
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    void answer.catch(() => undefined);
    await settleNoise();

    // One more promise in between would resume the caller a microtask later.
    expect(posted[0]).toBe(request.promise);
    expect(reaction).not.toHaveBeenCalled();
    transport.session.close();
    retireAllRemoteSessions();
    await settleNoise();
  });

  it("leaves a later sign-in on the open connection out of the connect", () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    installRemoteDialMarks();
    const at = (ms: number, step: RemoteDialStep) => {
      now = ms;
      noteRemoteDial(session, HOST_ID, step);
    };
    at(0, "dial");
    at(0, "grant-post");
    at(30, "grant-answer");
    at(40, "ready");
    // A re-authentication's grant, long after the connect.
    at(500, "grant-post");
    at(900, "grant-answer");
    traffic(910, "request", 1);
    traffic(920, "answer", 1);
    vi.advanceTimersByTime(0);

    expect(lines("[remote-dial]")).toEqual([
      expect.objectContaining({ grant_ms: 30 }),
    ]);
  });

  it("is timed in any window that lists computers", () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const directory = newDirectory(() =>
      Promise.resolve({ kind: "hosts", entries: [] }),
    );
    noteRemoteDial(session, HOST_ID, "dial");
    noteRemoteDial(session, HOST_ID, "closed");
    vi.advanceTimersByTime(0);

    expect(lines("[remote-dial]")).toHaveLength(1);
    directory.dispose();
  });

  function ready(): void {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    installRemoteDialMarks();
    now = 10;
    noteRemoteDial(session, HOST_ID, "dial");
    now = 40;
    noteRemoteDial(session, HOST_ID, "ready");
    vi.advanceTimersByTime(0);
  }

  it("keeps the first handoff per kind when replies cross and a second request answers first", () => {
    ready();
    traffic(50, "answer", 1);
    traffic(60, "request", 1);
    traffic(65, "subscribe", 3);
    traffic(66, "request", 5);
    traffic(67, "answer", 5);
    traffic(70, "answer", 3);
    flushTraffic();
    expect(lines("[remote-request]")).toEqual([]);
    expect(lines("[remote-subscribe]")).toEqual([
      { hostId: HOST_ID, dial: 1, sentMs: 65, answerMs: 70 },
    ]);
    traffic(75, "answer", 3);
    traffic(90, "answer", 1);
    traffic(95, "answer", 1);
    flushTraffic();
    expect(lines("[remote-request]")).toEqual([
      { hostId: HOST_ID, dial: 1, sentMs: 60, answerMs: 90 },
    ]);
    expect(lines("[remote-subscribe]")).toHaveLength(1);
  });

  it("excludes idle time and still measures a subscription after the unary answer", () => {
    ready();
    expect(lines("[remote-dial]")).toEqual([
      expect.objectContaining({ dialStartMs: 10, ready_ms: 30 }),
    ]);
    traffic(600, "request", 1);
    traffic(620, "answer", 1);
    flushTraffic();
    expect(lines("[remote-request]")).toEqual([
      { hostId: HOST_ID, dial: 1, sentMs: 600, answerMs: 620 },
    ]);
    traffic(640, "request", 3);
    traffic(660, "answer", 3);
    traffic(700, "subscribe", 5);
    traffic(750, "answer", 5);
    flushTraffic();
    expect(lines("[remote-request]")).toHaveLength(1);
    expect(lines("[remote-subscribe]")).toEqual([
      { hostId: HOST_ID, dial: 1, sentMs: 700, answerMs: 750 },
    ]);
  });

  it("emits ready once when closed without traffic and ignores late messages", () => {
    ready();
    now = 900;
    noteRemoteDial(session, HOST_ID, "closed");
    traffic(910, "subscribe", 1);
    traffic(920, "answer", 1);
    vi.advanceTimersByTime(0);
    flushTraffic();
    expect(lines("[remote-dial]")).toEqual([
      expect.objectContaining({ ready_ms: 30 }),
    ]);
    expect(lines("[remote-subscribe]")).toEqual([]);
    expect(lines("[remote-request]")).toEqual([]);
  });
});
