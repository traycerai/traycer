import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MutableBearerLease,
  type OpenFrameBearerSource,
} from "../../auth/bearer-source";
import { NO_TRANSPORT_EVIDENCE } from "../../host-selection/transport-evidence";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import {
  createReleasedHostMemory,
  processReleasedHosts,
} from "../released-sign-on";
import { TEST_CLIENT_IDENTITY } from "../../test-fixtures/client-identity";
import {
  FakeNativeWebSocket,
  NEVER_MS,
} from "../../test-fixtures/dial-gate-harness";
import { createWhatwgWebSocketFactory } from "../whatwg-ws-factory";
import { WsRpcClient } from "../ws-rpc-client";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { UNARY_CAPABILITY_PERSISTENT_SESSION } from "@traycer/protocol/framework/index";

const USER_ID = "credential-renewal-user";
const HOST_ID = mockLocalHostEntry.hostId;

function fieldOf(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function frameOf(raw: string): object {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("the RPC frame was not an object");
  return parsed;
}

function rpcClient(options: {
  readonly hostBearerFor: (
    hostId: string,
    signIn: OpenFrameBearerSource,
    waitForMint: boolean,
    callSignal: AbortSignal,
  ) => Promise<OpenFrameBearerSource | null>;
  readonly heldHostBearerFor: (
    hostId: string,
    signIn: OpenFrameBearerSource,
  ) => OpenFrameBearerSource | null;
}): WsRpcClient<typeof hostRpcRegistry> {
  let requestSequence = 0;
  return new WsRpcClient({
    releasedHosts: createReleasedHostMemory(),
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostRpcRegistry,
    requestId: () => `credential-renewal-${++requestSequence}`,
    webSocketFactory: createWhatwgWebSocketFactory(),
    dialTimeoutMs: NEVER_MS,
    frameTimeoutMs: NEVER_MS,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
    credentialRenewalProbe: (send) => send("host.status", {}),
    ...options,
  });
}

async function openPersistentStatusSession(
  client: WsRpcClient<typeof hostRpcRegistry>,
  lease: OpenFrameBearerSource,
  websocketUrl: string,
): Promise<FakeNativeWebSocket> {
  const socketIndex = FakeNativeWebSocket.instances.length;
  const initialCall = client.request(
    "host.status",
    {},
    {
      idempotencyKey: null,
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
      authority: {
        endpoint: { hostId: HOST_ID, websocketUrl },
        bearer: lease,
        abortSignal: new AbortController().signal,
      },
    },
  );
  await vi.waitFor(() =>
    expect(FakeNativeWebSocket.instances).toHaveLength(socketIndex + 1),
  );
  const socket = FakeNativeWebSocket.instances[socketIndex];
  if (socket === undefined) throw new Error("RPC socket did not dial");
  socket.fireOpen();
  await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
  const open = frameOf(socket.sent[0]);
  socket.fireMessage(
    JSON.stringify({
      kind: "openAck",
      manifest: fieldOf(open, "manifest"),
      optionalManifest: fieldOf(open, "optionalManifest"),
      capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
    }),
  );
  await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
  const initialRequest = frameOf(socket.sent[1]);
  expect(fieldOf(initialRequest, "method")).toBe("host.status");
  socket.fireMessage(
    JSON.stringify({
      kind: "response",
      requestId: fieldOf(initialRequest, "requestId"),
      method: fieldOf(initialRequest, "method"),
      schemaVersion: fieldOf(initialRequest, "schemaVersion"),
      result: {
        ready: true,
        hostVersion: "1.0.0",
        protocolVersion: { major: 1, minor: 0 },
      },
      error: null,
    }),
  );
  await expect(initialCall).resolves.toMatchObject({ ready: true });
  return socket;
}

function answerStatus(socket: FakeNativeWebSocket, request: object): void {
  socket.fireMessage(
    JSON.stringify({
      kind: "response",
      requestId: fieldOf(request, "requestId"),
      method: fieldOf(request, "method"),
      schemaVersion: fieldOf(request, "schemaVersion"),
      result: {
        ready: true,
        hostVersion: "1.0.0",
        protocolVersion: { major: 1, minor: 0 },
      },
      error: null,
    }),
  );
}

function answerSentStatusFrames(
  socket: FakeNativeWebSocket,
  token: string,
): { readonly first: Promise<object>; readonly frames: object[] } {
  const frames: object[] = [];
  let resolveFirst!: (frame: object) => void;
  const first = new Promise<object>((resolve) => {
    resolveFirst = resolve;
  });
  const send = socket.send.bind(socket);
  socket.send = (raw) => {
    send(raw);
    const frame = frameOf(raw);
    if (
      fieldOf(frame, "method") !== "host.status" ||
      fieldOf(frame, "token") !== token
    )
      return;
    frames.push(frame);
    if (frames.length === 1) resolveFirst(frame);
    answerStatus(socket, frame);
  };
  return { first, frames };
}

describe("persistent RPC credential renewal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;
    processReleasedHosts.forgetAll();
  });

  afterEach(() => {
    for (const socket of FakeNativeWebSocket.instances)
      socket.fireClose(1006, "test teardown");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    processReleasedHosts.forgetAll();
  });

  it("probes every ready URL session once on its existing socket", async () => {
    const lease = new MutableBearerLease("sign-in-token", USER_ID);
    const nextBearer = new MutableBearerLease("renewed-host-token", USER_ID);
    const client = rpcClient({
      hostBearerFor: (_hostId, signIn) => Promise.resolve(signIn),
      heldHostBearerFor: () => nextBearer,
    });
    const first = await openPersistentStatusSession(
      client,
      lease,
      "wss://rpc-a.example.test/",
    );
    const second = await openPersistentStatusSession(
      client,
      lease,
      "wss://rpc-b.example.test/",
    );
    expect(FakeNativeWebSocket.instances).toHaveLength(2);

    const firstProbes = answerSentStatusFrames(first, "renewed-host-token");
    const secondProbes = answerSentStatusFrames(second, "renewed-host-token");
    const renewal = client.renewSessionCredentials(HOST_ID, () => lease);
    const [firstProbe, secondProbe] = await Promise.all([
      firstProbes.first,
      secondProbes.first,
    ]);
    for (const probe of [firstProbe, secondProbe]) {
      expect(fieldOf(probe, "kind")).toBe("request");
      expect(fieldOf(probe, "method")).toBe("host.status");
      expect(fieldOf(probe, "token")).toBe("renewed-host-token");
    }
    expect(FakeNativeWebSocket.instances).toHaveLength(2);
    await renewal;
    expect(first.sent).toHaveLength(3);
    expect(second.sent).toHaveLength(3);
    expect(firstProbes.frames).toEqual([firstProbe]);
    expect(secondProbes.frames).toEqual([secondProbe]);
  });

  it("does not ask the minting bearer lookup when no held host bearer is usable", async () => {
    const lease = new MutableBearerLease("sign-in-token", USER_ID);
    const hostBearerFor = vi.fn(
      (_hostId: string, signIn: OpenFrameBearerSource) =>
        Promise.resolve(signIn),
    );
    const client = rpcClient({
      hostBearerFor,
      heldHostBearerFor: () => null,
    });
    const socket = await openPersistentStatusSession(
      client,
      lease,
      "wss://rpc-held-token.example.test/",
    );
    const lookupCallsBeforeProbe = hostBearerFor.mock.calls.length;

    const renewal = client.renewSessionCredentials(HOST_ID, () => lease);
    await vi.advanceTimersByTimeAsync(0);

    expect(hostBearerFor).toHaveBeenCalledTimes(lookupCallsBeforeProbe);
    expect(socket.sent).toHaveLength(2);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);
    await renewal;
  });
});
