import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clientFrameSchema,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  type ClientFrame,
} from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  createRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { createWhatwgWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-ws-factory";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { FakeNativeWebSocket } from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { z } from "zod";
import {
  mountCreate,
  openDeadlineWindow,
  type DeadlineWindow,
} from "./landing-send-deadline.fixture";

/**
 * A landing Send's `epic.create` past its deadline, on this computer's socket
 * transport: no further attempt is written, and one already written is left
 * alone. Only the platform `WebSocket` is faked.
 */

/** Longer than any deadline here, so no transport timer decides a case. */
const TRANSPORT_TIMEOUT_MS = 600_000;

const ONE_SHOT = [UNARY_CAPABILITY_IDEMPOTENCY_KEY];
const PERSISTENT = [
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
];

const createParams = z.object({ epic: z.object({ id: z.string() }) });

function framesOn(socket: FakeNativeWebSocket): ClientFrame[] {
  return socket.sent.map(
    (raw) => clientFrameSchema.parse(JSON.parse(raw)) as ClientFrame,
  );
}

function requestsOn(socket: FakeNativeWebSocket) {
  return framesOn(socket).flatMap((frame) =>
    frame.kind === "request" ? [frame] : [],
  );
}

/** The epic of every `epic.create` written on any socket, in socket order. */
function writtenCreates(): string[] {
  return FakeNativeWebSocket.instances.flatMap((socket) =>
    requestsOn(socket)
      .filter((frame) => frame.method === "epic.create")
      .map((frame) => createParams.parse(frame.params).epic.id),
  );
}

async function socketAt(index: number): Promise<FakeNativeWebSocket> {
  await vi.waitFor(() => {
    expect(FakeNativeWebSocket.instances.length).toBeGreaterThan(index);
  });
  return FakeNativeWebSocket.instances[index];
}

/** The platform opens the socket; the client writes its `open` frame. */
async function connect(socket: FakeNativeWebSocket): Promise<void> {
  socket.fireOpen();
  await vi.waitFor(() => {
    expect(socket.sent.length).toBeGreaterThan(0);
  });
}

/** The host admits the socket, serving what the client offered. */
function acknowledge(
  socket: FakeNativeWebSocket,
  capabilities: readonly string[],
): void {
  const open = framesOn(socket)[0];
  if (open.kind !== "open") throw new Error("expected the open frame first");
  socket.fireMessage(
    JSON.stringify({
      kind: "openAck",
      manifest: open.manifest,
      optionalManifest: open.optionalManifest,
      capabilities,
    }),
  );
}

function answerCreate(socket: FakeNativeWebSocket): void {
  const request = requestsOn(socket).find(
    (frame) => frame.method === "epic.create",
  );
  if (request === undefined) throw new Error("no create to answer");
  socket.fireMessage(
    JSON.stringify({
      kind: "response",
      requestId: request.requestId,
      method: request.method,
      schemaVersion: request.schemaVersion,
      result: { roomInfo: null, task: null, initialTurnStarted: null },
      error: null,
    }),
  );
}

async function createWritten(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(writtenCreates().length).toBeGreaterThanOrEqual(count);
  });
}

let desktop: DeadlineWindow;
let transport: WsRpcClient<HostRpcRegistry>;
let closeCreate: (() => void) | null = null;

function mountLocal(sleep: (ms: number) => Promise<void>) {
  const mounted = mountCreate(
    createRetryingMessenger<HostRpcRegistry>(transport, {
      ...DEFAULT_TRANSPORT_RETRY_POLICY,
      sleep,
    }),
  );
  closeCreate = mounted.close;
  return mounted;
}

describe("a landing Send's create at its deadline, on the local transport", () => {
  beforeEach(async () => {
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    desktop = await openDeadlineWindow();
    let requests = 0;
    transport = new WsRpcClient<HostRpcRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostRpcRegistry,
      requestId: () => `request-${(requests += 1)}`,
      webSocketFactory: createWhatwgWebSocketFactory(),
      dialTimeoutMs: TRANSPORT_TIMEOUT_MS,
      frameTimeoutMs: TRANSPORT_TIMEOUT_MS,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
  });

  afterEach(async () => {
    cleanup();
    closeCreate?.();
    closeCreate = null;
    transport.releaseIdleLocalSessions();
    // Gives back any slot of the process-wide dial gate still held.
    for (const socket of FakeNativeWebSocket.instances)
      socket.fireClose(1000, "test-over");
    FakeNativeWebSocket.instances.length = 0;
    resetNegotiatedManifests();
    await desktop.close();
    vi.unstubAllGlobals();
  });

  it("never writes a create still queued behind another when its deadline passes", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-queued");
    void app.create("epic-queued");
    const first = await socketAt(0);
    await connect(first);
    acknowledge(first, PERSISTENT);
    await createWritten(1);
    const queued = Promise.withResolvers<void>();
    const request = HostRequestCoordinator.prototype.request;
    vi.spyOn(HostRequestCoordinator.prototype, "request").mockImplementation(
      function (submission) {
        if (
          submission.method === "epic.create" &&
          createParams.parse(submission.params).epic.id === "epic-queued"
        )
          queued.resolve();
        return request.call(this, submission);
      },
    );
    void app.create("epic-queued");
    await queued.promise;
    expect(writtenCreates()).toEqual(["epic-queued"]);

    await desktop.passDeadline("epic-queued");
    void app.create("epic-next");
    answerCreate(first);
    await createWritten(2);

    expect(writtenCreates()).toEqual(["epic-queued", "epic-next"]);
  });

  it("writes no second attempt once the deadline passes during the retry's wait", async () => {
    const waiting = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const app = mountLocal(() => {
      waiting.resolve();
      return retry.promise;
    });
    await desktop.stamp("epic-retried");
    void app.create("epic-retried");
    // The dial fails before the host is reached, which the transport retries.
    (await socketAt(0)).fireClose(1006, "connection refused");
    await waiting.promise;

    await desktop.passDeadline("epic-retried");
    void app.create("epic-next");
    retry.resolve();
    const second = await socketAt(1);
    await connect(second);
    acknowledge(second, PERSISTENT);
    await createWritten(1);

    expect(writtenCreates()).toEqual(["epic-next"]);
  });

  it("dials no one-shot socket for a create whose deadline passed before its dial", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-undialled");
    // Another call is finding out what the host serves; the create waits for it.
    void app.client.request("host.status", {}).catch(() => undefined);
    const discovering = await socketAt(0);
    await connect(discovering);
    void app.create("epic-undialled");
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);

    await desktop.passDeadline("epic-undialled");
    void app.create("epic-next");
    // A host with no persistent session: every call dials its own socket.
    acknowledge(discovering, ONE_SHOT);
    const dialled = await socketAt(1);
    await connect(dialled);
    acknowledge(dialled, ONE_SHOT);
    await createWritten(1);

    expect(writtenCreates()).toEqual(["epic-next"]);
    expect(FakeNativeWebSocket.instances).toHaveLength(2);
  });

  it("writes nothing on a one-shot socket whose deadline passed before the host admitted it", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-unadmitted");
    void app.create("epic-unadmitted");
    const socket = await socketAt(0);
    await connect(socket);

    await desktop.passDeadline("epic-unadmitted");
    acknowledge(socket, ONE_SHOT);
    await vi.waitFor(() => {
      expect(socket.closed !== null || writtenCreates().length > 0).toBe(true);
    });

    expect(writtenCreates()).toEqual([]);
  });

  it("writes nothing on a persistent session whose deadline passed before the write", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-unwritten");
    void app.client.request("host.status", {}).catch(() => undefined);
    const session = await socketAt(0);
    await connect(session);
    void app.create("epic-unwritten");
    await vi.advanceTimersByTimeAsync(0);

    await desktop.passDeadline("epic-unwritten");
    void app.create("epic-next");
    acknowledge(session, PERSISTENT);
    await createWritten(1);

    expect(writtenCreates()).toEqual(["epic-next"]);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);
  });

  it.each([
    ["persistent session", PERSISTENT],
    ["one-shot socket", ONE_SHOT],
  ] as const)(
    "leaves a create already written on a %s alone when its deadline passes",
    async (_path, capabilities) => {
      const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
      await desktop.stamp("epic-written");
      void app.create("epic-written");
      const socket = await socketAt(0);
      await connect(socket);
      acknowledge(socket, capabilities);
      await createWritten(1);

      await desktop.passDeadline("epic-written");
      await vi.advanceTimersByTimeAsync(0);

      expect(framesOn(socket).map((frame) => frame.kind)).toEqual([
        "open",
        "request",
      ]);
      expect(socket.closed).toBeNull();
    },
  );
});
