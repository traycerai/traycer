import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  defineFloorAwareVersionedRpcRegistry,
  defineRpcContract,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { SESSION_CAPABILITY_EARLY_REQUESTS } from "@traycer/protocol/host-transport/mux";
import {
  mayHaveReachedHost,
  RetryableTransportError,
} from "../../host-messenger";
import { RemoteSession } from "../remote-session";
import { cursorStreamRegistry } from "./cursor-stream-registry";
import { FakeRelayHost } from "./fake-relay-host";

const WAIT = { timeout: 10_000, interval: 10 } as const;
const V1 = { major: 1, minor: 0 };

const statusRegistry: VersionedRpcRegistry =
  defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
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

type Session = RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>;
type Established = ReadonlyArray<string | null | undefined>;

/** The browser's store: what one page keeps, the next one reads. */
class Kept {
  constructor(public hello: string | null) {}
  read(): string | null {
    return this.hello;
  }
  keep(hello: string): void {
    this.hello = hello;
  }
}

/** A host that holds early requests, and has not decided on the `open` yet. */
function undecidedHost(): FakeRelayHost {
  const relay = new FakeRelayHost();
  relay.floorRpcManifest = { "host.status": V1 };
  relay.streamManifest = { "cursor.subscribe": V1 };
  relay.openAckCapabilities = [SESSION_CAPABILITY_EARLY_REQUESTS];
  relay.openAckHostInstanceId = "process-1";
  relay.stallOpens = true;
  return relay;
}

function helloOf(relay: FakeRelayHost): string {
  return JSON.stringify({
    manifest: {
      rpc: relay.floorRpcManifest,
      optionalRpc: relay.optionalRpcManifest,
      stream: relay.streamManifest,
    },
    capabilities: relay.openAckCapabilities,
  });
}

function startSession(
  relay: FakeRelayHost,
  kept: Kept,
): {
  readonly session: Session;
  readonly established: Established;
  readonly dialSuccess: () => number;
} {
  let nextRequestId = 0;
  const established: Array<string | null | undefined> = [];
  let successes = 0;
  const session: Session = new RemoteSession({
    hostId: "host-1",
    attachBaseUrl: "wss://relay.test/attach",
    hostStaticPublicKey: relay.hostStaticPublicKey,
    hostStaticPqPublicKey: null,
    grantProvider: () =>
      Promise.resolve({
        kind: "ok" as const,
        grant: { grant: "grant-jws", expiresInSeconds: 300 },
      }),
    keptHello: kept,
    releasedSignOn: null,
    hostToken: () => "valid-token",
    auth: null,
    door: null,
    showsNobodySignedIn: false,
    clock: null,
    rpcRegistry: statusRegistry,
    streamRegistry: cursorStreamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `req-${(nextRequestId += 1)}`,
    evidence: {
      ...NO_TRANSPORT_EVIDENCE,
      sessionEstablished: (
        _hostId: string,
        _sessionId: string,
        _transportKind: string,
        hostInstanceId: string | null | undefined,
      ) => {
        established.push(hostInstanceId);
      },
      reportDialSuccess: () => {
        successes += 1;
      },
    },
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
  });
  onTestFinished(() => session.close());
  session.start();
  return { session, established, dialSuccess: () => successes };
}

const askStatus = (session: Session): Promise<unknown> =>
  session.sendUnary(
    "host.status",
    {},
    null,
    null,
    null,
    undefined,
    false,
    null,
  );

describe("requests behind the first open", () => {
  it("leave before the host has answered it, and the answer confirms the connection", async () => {
    const relay = undecidedHost();
    relay.skipUnaryAutoRespond = true;
    const kept = new Kept(helloOf(relay));
    const { session, established, dialSuccess } = startSession(relay, kept);
    session.subscribe("cursor.subscribe", { cursor: null });
    void askStatus(session).catch(() => undefined);

    await vi.waitFor(() => {
      expect(relay.unaryRequests.map((r) => r.method)).toEqual(["host.status"]);
      expect(relay.subscribeStreamIds).toHaveLength(1);
    }, WAIT);
    expect(relay.openDecisions).toEqual([]);
    expect(session.isReady()).toBe(true);
    // No host process has vouched for this session, and no dial succeeded yet.
    expect(established).toEqual([undefined]);
    expect(dialSuccess()).toBe(0);

    await relay.releaseStalledOpens();
    await vi.waitFor(() => expect(dialSuccess()).toBe(1), WAIT);
    expect(established).toEqual([undefined, "process-1"]);
    expect(relay.subscribeStreamIds).toHaveLength(1);
    expect(relay.unaryRequests).toHaveLength(1);
    expect(relay.openBearers).toHaveLength(1);
  });

  it.each([
    ["nothing is kept", () => null],
    [
      "the host discards what comes early",
      (relay: FakeRelayHost) =>
        helloOf(relay).replace(SESSION_CAPABILITY_EARLY_REQUESTS, "other"),
    ],
    ["what is kept is damaged", () => "{"],
  ])("wait for the answer when %s", async (_why, keptFor) => {
    const relay = undecidedHost();
    const kept = new Kept(keptFor(relay));
    const { session } = startSession(relay, kept);
    const answer = askStatus(session);
    await relay.waitForOpenCount(1);
    expect(session.isReady()).toBe(false);
    expect(relay.unaryRequests).toEqual([]);

    await relay.releaseStalledOpens();
    await expect(answer).resolves.toEqual({ ready: true });
    // The next page has an answer to go by.
    expect(kept.hello).toBe(helloOf(relay));
  });

  it("count as never sent when the host refuses the session, and the next connection waits", async () => {
    const relay = undecidedHost();
    relay.skipUnaryAutoRespond = true;
    relay.decideOpen = (_token, index) =>
      index > 0
        ? { kind: "ack" }
        : {
            kind: "fatal",
            details: {
              code: "TEAM_HOST_RECONNECTING",
              reason: "not now",
              incompatibleMethods: null,
              upgradeGuidance: null,
              retryable: true,
            },
          };
    const { session, established, dialSuccess } = startSession(
      relay,
      new Kept(helloOf(relay)),
    );
    session.subscribe("cursor.subscribe", { cursor: null });
    const refused = askStatus(session).catch((error: unknown) => error);
    await vi.waitFor(() => expect(relay.unaryRequests).toHaveLength(1), WAIT);
    await relay.releaseStalledOpens();
    expect(mayHaveReachedHost(await refused)).toBe(false);
    expect(session.isReady()).toBe(false);
    expect(dialSuccess()).toBe(0);

    await relay.waitForOpenCount(2);
    expect(session.isReady()).toBe(false);
    expect(relay.subscribeStreamIds).toHaveLength(1);
    await relay.releaseStalledOpens();
    await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
    expect(established).toEqual([undefined, "process-1"]);
    expect(relay.subscribeStreamIds).toHaveLength(2);
  });

  it("may have run when the host ends a session it had let in", async () => {
    const relay = undecidedHost();
    relay.skipUnaryAutoRespond = true;
    relay.decideOpen = () => ({
      kind: "fatal",
      ranRequests: true,
      details: {
        code: "TEAM_HOST_RECONNECTING",
        reason: "not now",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      },
    });
    const { session } = startSession(relay, new Kept(helloOf(relay)));
    const ended = askStatus(session).catch((error: unknown) => error);
    await vi.waitFor(() => expect(relay.unaryRequests).toHaveLength(1), WAIT);
    await relay.releaseStalledOpens();
    expect(mayHaveReachedHost(await ended)).toBe(true);
  });

  it("carry the reason when the host refuses the session for good", async () => {
    const relay = undecidedHost();
    relay.skipUnaryAutoRespond = true;
    const details = {
      code: "INCOMPATIBLE",
      reason: "update the app",
      incompatibleMethods: null,
      upgradeGuidance: null,
    };
    relay.decideOpen = () => ({ kind: "fatal", details });
    const { session } = startSession(relay, new Kept(helloOf(relay)));
    const refused = askStatus(session).catch((error: unknown) => error);
    await vi.waitFor(() => expect(relay.unaryRequests).toHaveLength(1), WAIT);
    await relay.releaseStalledOpens();
    const error = await refused;
    expect(error).not.toBeInstanceOf(RetryableTransportError);
    expect(error).toMatchObject({ fatalDetails: details });
    expect(mayHaveReachedHost(error)).toBe(false);
    expect(session.isClosed()).toBe(true);
  });

  it("connect again when the host no longer serves what they were shaped for", async () => {
    const relay = undecidedHost();
    const kept = new Kept(
      helloOf(relay).replace(
        '"cursor.subscribe":{"major":1,"minor":0}',
        '"cursor.subscribe":{"major":1,"minor":1}',
      ),
    );
    const { session } = startSession(relay, kept);
    session.subscribe("cursor.subscribe", { cursor: null });
    await vi.waitFor(
      () => expect(relay.subscribeStreamIds).toHaveLength(1),
      WAIT,
    );
    await relay.releaseStalledOpens();
    await relay.waitForOpenCount(2);
    expect(kept.hello).toBe(helloOf(relay));
    await relay.releaseStalledOpens();
    await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
    expect(relay.subscribeStreamIds).toHaveLength(2);
  });

  it("stay on their connection when the host serves more than before", async () => {
    const relay = undecidedHost();
    const kept = new Kept(
      JSON.stringify({
        manifest: {
          rpc: relay.floorRpcManifest,
          optionalRpc: {},
          stream: {},
        },
        capabilities: relay.openAckCapabilities,
      }),
    );
    const { session, dialSuccess } = startSession(relay, kept);
    expect(session.isReady()).toBe(false);
    await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
    expect(session.getMethodSupport("cursor.subscribe")).toBe("unsupported");
    await relay.releaseStalledOpens();
    await vi.waitFor(() => expect(dialSuccess()).toBe(1), WAIT);
    expect(session.getMethodSupport("cursor.subscribe")).toBe("supported");
    expect(relay.openBearers).toHaveLength(1);
  });
});
