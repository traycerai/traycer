import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { noteRemoteDial } from "@traycer/protocol/host-transport/remote/dial-timing";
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
import {
  emptyStreamRegistry,
  FakeRelayHost,
} from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { z } from "zod";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { appLogger } from "@/lib/logger";
import {
  askListing,
  installRemoteDialMarks,
  resetRemoteDialMarksForTests,
} from "@/lib/perf/remote-connect-marks";

const HOST_ID = "remote-marks-host";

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

beforeEach(() => {
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  info = vi.spyOn(appLogger, "info");
});

afterEach(() => {
  resetRemoteDialMarksForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("[remote-listed]", () => {
  it("marks a computer once each time a listing first shows it dialable, with who asked", async () => {
    const dialable = { ...mockRemoteHostEntry, hostId: HOST_ID };
    let entries: HostDirectoryEntry[] = [{ ...dialable, websocketUrl: null }];
    const directory = new HostDirectoryService({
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
      remoteFetcher: () => {
        now += 40;
        return Promise.resolve({ kind: "hosts", entries });
      },
    });
    await directory.start();
    expect(lines("[remote-listed]")).toEqual([]);

    entries = [dialable];
    now = 1_000;
    await askListing("registration", () => directory.refresh());
    now = 2_000;
    await directory.refresh();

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
});

describe("[remote-dial]", () => {
  it("splits one real relay connect up to the first answer, and says nothing about the person", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    countWebCrypto();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => {
        now += 30;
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
    let requests = 0;
    const transport = createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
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
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: relay.factory,
      requestId: () => `req-${(requests += 1)}`,
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (transport === null) throw new Error("expected a built transport");
    now = 500;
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
    await settleNoise();
    await answer;

    const written = lines("[remote-dial]");
    expect(written).toHaveLength(1);
    expect(written[0]).toStrictEqual({
      hostId: HOST_ID,
      dial: 1,
      dialStartMs: 500,
      firstRequestSentMs: 530,
      firstAnswerMs: 530,
      grant_ms: 30,
      grant_preflight_ms: null,
      adopt_ms: 0,
      relay_attach_ms: 0,
      parked_ms: null,
      peer_ms: 0,
      open_ms: 0,
    });
    transport.session.close();
    retireAllRemoteSessions();
    await settleNoise();
  });

  it("sums the wait for an absent computer into one dial, and counts the next connect", () => {
    installRemoteDialMarks();
    const at = (ms: number, step: Parameters<typeof noteRemoteDial>[1]) => {
      now = ms;
      noteRemoteDial(HOST_ID, step);
    };
    at(10, "dial");
    at(20, "socket");
    at(30, "attached");
    at(35, "parked");
    at(135, "dial");
    at(140, "socket");
    at(150, "attached");
    at(180, "opening");
    at(200, "ready");
    at(210, "request");
    at(260, "answer");
    at(300, "request");
    at(400, "dial");
    at(410, "closed");

    expect(lines("[remote-dial]")).toEqual([
      expect.objectContaining({
        dial: 1,
        dialStartMs: 10,
        firstRequestSentMs: 210,
        firstAnswerMs: 260,
        relay_attach_ms: 10,
        parked_ms: 100,
        peer_ms: 30,
        open_ms: 20,
      }),
      expect.objectContaining({ dial: 2, dialStartMs: 400, open_ms: null }),
    ]);
  });
});
