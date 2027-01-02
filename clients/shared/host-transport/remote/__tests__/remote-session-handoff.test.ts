import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  defineFloorAwareVersionedRpcRegistry,
  defineRpcContract,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  guardHostDispatch,
  onHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { NoiseChannel } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  decodeMuxFrame,
  MuxFrameType,
  SESSION_CAPABILITY_RESUME,
} from "@traycer/protocol/host-transport/mux";
import {
  encodeResumeFrame,
  parseResumeFrame,
} from "@traycer/protocol/host-transport/resume-ledger";
import {
  HostRequestAbortedError,
  mayHaveReachedHost,
  type HostRequestAuthority,
} from "../../host-messenger";
import type { IStreamWebSocketFactory } from "../../ws-stream-factory";
import { RemoteSession } from "../remote-session";
import { emptyStreamRegistry, FakeRelayHost } from "./fake-relay-host";

const WAIT = { timeout: 10_000, interval: 50 } as const;
const TEST_BUDGET_MS = 15_000;

const HOST_STATUS_CONTRACT = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ ready: z.boolean() }),
});

const statusRegistry: VersionedRpcRegistry =
  defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
    "host.status": {
      1: {
        latestMinor: 0,
        versions: {
          0: {
            contract: HOST_STATUS_CONTRACT,
            upgradeFromPreviousVersion: null,
          },
        },
        downgradePathsFromLatest: {},
      },
    },
  });

type Session = RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>;

const opened: Session[] = [];

async function readySession(
  relay: FakeRelayHost,
  webSocketFactory: IStreamWebSocketFactory,
): Promise<Session> {
  relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
  let nextRequestId = 0;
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
    releasedSignOn: null,
    hostToken: () => "valid-token",
    auth: null,
    door: null,
    showsNobodySignedIn: false,
    clock: null,
    rpcRegistry: statusRegistry,
    streamRegistry: emptyStreamRegistry,
    webSocketFactory,
    requestId: () => `req-${(nextRequestId += 1)}`,
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
  });
  opened.push(session);
  session.start();
  await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
  return session;
}

function callStatus(
  session: Session,
  params: object,
  signal: AbortSignal,
): Promise<unknown> {
  return session.sendUnary(
    "host.status",
    params,
    null,
    signal,
    null,
    undefined,
    false,
    null,
  );
}

/**
 * The host leg is back. The fake relay has no resume of its own, so the
 * client's RESUME is answered here with the number of frames it has read, and
 * the client sends the rest from its ledger.
 */
async function attachAndResume(relay: FakeRelayHost): Promise<void> {
  relay.sendHostAttachment("host_attached");
  const resume = await vi.waitFor(() => {
    const frame = relay.clientFrames.find(
      (candidate) => candidate.type === MuxFrameType.RESUME,
    );
    const parsed = frame === undefined ? null : parseResumeFrame(frame);
    if (parsed === null) throw new Error("the client has sent no RESUME");
    return parsed;
  }, WAIT);
  const received = relay.clientFrames.filter(
    (frame) => frame.type !== MuxFrameType.RESUME,
  ).length;
  relay.deliverToClient(
    await relay.encryptFrame(
      decodeMuxFrame(encodeResumeFrame(received, resume.attempt)),
    ),
  );
}

/**
 * The relay's own factory, with switches that lose what the client writes, or
 * hold it and write it in order on release.
 */
function interruptibleFactory(relay: FakeRelayHost): {
  readonly factory: IStreamWebSocketFactory;
  readonly lose: (losing: boolean) => void;
  readonly lost: () => number;
  readonly hold: () => void;
  readonly held: () => number;
  readonly release: () => void;
} {
  let losing = false;
  let lost = 0;
  let holding = false;
  const queued: (() => void)[] = [];
  return {
    factory: {
      create: (url, priority) => {
        const socket = relay.factory.create(url, priority);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (losing && typeof data !== "string") {
            lost += 1;
            return;
          }
          if (holding && typeof data !== "string") {
            queued.push(() => send(data));
            return;
          }
          send(data);
        };
        return socket;
      },
    },
    lose: (next) => {
      losing = next;
    },
    lost: () => lost,
    hold: () => {
      holding = true;
    },
    held: () => queued.length,
    release: () => {
      holding = false;
      for (const write of queued.splice(0)) write();
    },
  };
}

/** Holds each request frame's seal; `reached` counts the seals asked for. */
function holdRequestSeals(): {
  readonly reached: () => number;
  readonly releaseNext: () => void;
  readonly releaseAll: () => void;
} {
  const original = NoiseChannel.prototype.encrypt;
  const gates: (() => void)[] = [];
  let holding = true;
  let reached = 0;
  vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
    async function (this: NoiseChannel, muxFrame: Uint8Array) {
      if (holding && muxFrame[1] === MuxFrameType.REQUEST) {
        reached += 1;
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
      }
      return original.call(this, muxFrame);
    },
  );
  return {
    reached: () => reached,
    releaseNext: () => gates.shift()?.(),
    releaseAll: () => {
      holding = false;
      for (const open of gates.splice(0)) open();
    },
  };
}

describe("RemoteSession tells the caller when it takes a request", () => {
  afterEach(() => {
    for (const session of opened.splice(0)) session.close();
    vi.restoreAllMocks();
  });

  it.each([
    { size: "one frame", params: {}, chunked: false },
    {
      size: "several frames",
      params: { padding: "x".repeat(200_000) },
      chunked: true,
    },
  ])(
    "once for a request of $size, before the host answers it",
    async ({ params, chunked }) => {
      const relay = new FakeRelayHost();
      const handedOff = vi.fn<() => void>();
      let takenBeforeAnswer = 0;
      relay.unaryResponseFor = () => {
        takenBeforeAnswer = handedOff.mock.calls.length;
        return { result: { ready: true }, error: null };
      };
      const session = await readySession(relay, relay.factory);
      const signal = onHostHandoff(new AbortController().signal, handedOff);

      await expect(callStatus(session, params, signal)).resolves.toEqual({
        ready: true,
      });

      expect(takenBeforeAnswer).toBe(1);
      expect(handedOff).toHaveBeenCalledTimes(1);
      expect(
        relay.clientFrames.filter(
          (frame) => frame.type === MuxFrameType.REQUEST,
        ).length > 1,
      ).toBe(chunked);
    },
    TEST_BUDGET_MS,
  );

  it(
    "never for a request whose dispatch check is withdrawn while it waits unsent",
    async () => {
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_RESUME];
      const session = await readySession(relay, relay.factory);
      let authorized = true;
      const check = vi.fn<() => boolean>(() => authorized);
      const handedOff = vi.fn<() => void>();
      const signal = onHostHandoff(
        guardHostDispatch(new AbortController().signal, check),
        handedOff,
      );

      relay.sendHostAttachment("host_detached");
      const refused = callStatus(session, {}, signal).then(
        () => null,
        (reason: unknown) => reason,
      );
      await vi.waitFor(() => expect(check).toHaveBeenCalled(), WAIT);
      authorized = false;
      await attachAndResume(relay);
      const error = await refused;

      expect(error).toBeInstanceOf(HostRequestAbortedError);
      expect(mayHaveReachedHost(error)).toBe(false);
      expect(relay.unaryRequests).toHaveLength(0);
      expect(handedOff).not.toHaveBeenCalled();
    },
    TEST_BUDGET_MS,
  );

  it(
    "once in all for a request whose lost frame is sent again on resume",
    async () => {
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_RESUME];
      const leg = interruptibleFactory(relay);
      const session = await readySession(relay, leg.factory);
      const handedOff = vi.fn<() => void>();
      const signal = onHostHandoff(new AbortController().signal, handedOff);

      leg.lose(true);
      const call = callStatus(session, {}, signal);
      await vi.waitFor(() => expect(leg.lost()).toBe(1), WAIT);
      expect(handedOff).toHaveBeenCalledTimes(1);
      relay.sendHostAttachment("host_detached");
      leg.lose(false);
      expect(relay.unaryRequests).toHaveLength(0);
      await attachAndResume(relay);

      await expect(call).resolves.toEqual({ ready: true });
      expect(relay.unaryRequests).toHaveLength(1);
      expect(handedOff).toHaveBeenCalledTimes(1);
    },
    TEST_BUDGET_MS,
  );

  it(
    "frees the active read when resume withdraws its canceled request",
    async () => {
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_RESUME];
      relay.claimReply = "same";
      const leg = interruptibleFactory(relay);
      const session = await readySession(relay, leg.factory);
      const coordinator = new HostRequestCoordinator({
        registry: statusRegistry,
        schedulingPolicy: {
          modeFor: () => "latest",
          joinResponseTimeoutMs: () => null,
        },
      });
      const waiter = new AbortController();
      const handoff = Promise.withResolvers<void>();
      const authority: HostRequestAuthority = {
        endpoint: { hostId: "host-1", websocketUrl: null },
        bearer: {
          getBearerToken: () => "valid-token",
          identity: { userId: "user-1" },
        },
        abortSignal: new AbortController().signal,
      };
      const execute = vi.fn((request: HostRequestAuthority) =>
        callStatus(
          session,
          {},
          onHostHandoff(request.abortSignal, handoff.resolve),
        ),
      );
      const submission = {
        hostId: "host-1",
        userId: "user-1",
        method: "host.status",
        params: {},
        authority,
        authorityDomain: { bindingToken: {}, requestContext: {} },
        execute,
      };
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const now = Date.now();
      try {
        leg.lose(true);
        const first = coordinator.request({
          ...submission,
          signal: waiter.signal,
        });
        const cancelled = expect(first).rejects.toMatchObject({
          reason: "waiter-cancelled",
        });
        await handoff.promise;
        expect(leg.lost()).toBe(1);
        relay.sendHostAttachment("host_detached");
        waiter.abort();
        await cancelled;
        leg.lose(false);

        const replacement = coordinator.request({
          ...submission,
          signal: undefined,
        });
        void replacement.catch(() => undefined);
        expect(execute).toHaveBeenCalledTimes(1);
        const resumed = Promise.withResolvers<void>();
        const stop = session.subscribeHostAttached(resumed.resolve);
        try {
          relay.sendHostAttachment("host_attached");
          await resumed.promise;
        } finally {
          stop();
        }
        expect(execute).toHaveBeenCalledTimes(2);
        await expect(execute.mock.results[0]?.value).rejects.toMatchObject({
          name: "HostRequestAbortedError",
          mayHaveDispatched: true,
        });
        await expect(replacement).resolves.toEqual({ ready: true });
        expect(relay.unaryRequests).toHaveLength(1);
        expect(relay.clientFrames).toContainEqual(
          expect.objectContaining({ type: MuxFrameType.CREDIT, streamId: 1 }),
        );
        expect(Date.now()).toBe(now);
      } finally {
        coordinator.dispose();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "once, after the request's seal finishes and before the socket has any of it",
    async () => {
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_RESUME];
      const leg = interruptibleFactory(relay);
      const session = await readySession(relay, leg.factory);
      const seals = holdRequestSeals();
      const handedOff = vi.fn<() => void>();
      const signal = onHostHandoff(new AbortController().signal, handedOff);

      try {
        const calls = Promise.all([
          callStatus(session, {}, new AbortController().signal),
          callStatus(session, {}, signal),
        ]);
        calls.catch(() => undefined);

        await vi.waitFor(() => expect(seals.reached()).toBe(1), WAIT);
        expect(handedOff).not.toHaveBeenCalled();
        expect(relay.unaryRequests).toHaveLength(0);

        seals.releaseNext();
        await vi.waitFor(() => expect(seals.reached()).toBe(2), WAIT);
        expect(handedOff).not.toHaveBeenCalled();
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );

        leg.hold();
        seals.releaseNext();
        await vi.waitFor(() => expect(leg.held()).toBe(1), WAIT);
        expect(handedOff).toHaveBeenCalledTimes(1);
        expect(relay.unaryRequests).toHaveLength(1);

        leg.release();
        await expect(calls).resolves.toEqual([
          { ready: true },
          { ready: true },
        ]);
        expect(relay.unaryRequests).toHaveLength(2);
        expect(
          new Set(relay.unaryRequests.map((request) => request.requestId)).size,
        ).toBe(2);
        expect(handedOff).toHaveBeenCalledTimes(1);
      } finally {
        seals.releaseAll();
        leg.release();
      }
    },
    TEST_BUDGET_MS,
  );
});
