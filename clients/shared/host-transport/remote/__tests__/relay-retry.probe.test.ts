import { expect, it, vi } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  RECONNECT_INITIAL_BACKOFF_MS,
  RELAY_DIAL_TIMEOUT_MS,
} from "@traycer/protocol/host-transport/remote/config";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import { NO_TRANSPORT_EVIDENCE } from "../../../host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "../../../test-fixtures/client-identity";
import { FakeNativeWebSocket } from "../../../test-fixtures/dial-gate-harness";
import { dialPriorityForMethod } from "../../dial-priority";
import { createWhatwgStreamWebSocketFactory } from "../../whatwg-stream-ws-factory";
import { hostDialGate } from "../../ws-dial-gate";
import { RemoteSession } from "../remote-session";
import { FakeRelayHost } from "./fake-relay-host";

it("starts the local task and chat before any of twelve relay retries frees a slot", async () => {
  vi.useFakeTimers();
  countWebCrypto();
  vi.stubGlobal("WebSocket", FakeNativeWebSocket);
  FakeNativeWebSocket.instances.length = 0;
  const factory = createWhatwgStreamWebSocketFactory();
  const publicKey = new FakeRelayHost().hostStaticPublicKey;
  // Hold the second batch at grant minting until every initial backoff is
  // over. Each retry then queues against the same instant of the fake clock.
  const retry = Promise.withResolvers<void>();
  const remotes = Array.from({ length: 12 }, (_, index) => {
    const hostId = `retry-${index}`;
    const failed = Promise.withResolvers<void>();
    const queued = Promise.withResolvers<void>();
    let attempt = 0;
    const session = new RemoteSession({
      hostId,
      showsNobodySignedIn: false,
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: publicKey,
      hostStaticPqPublicKey: null,
      grantProvider: async () => {
        if (++attempt > 1) await retry.promise;
        return {
          kind: "ok",
          grant: { grant: hostId, expiresInSeconds: 300 },
        };
      },
      identityAdmitted: () => true,
      releasedSignOn: null,
      hostToken: () => "token",
      auth: null,
      door: null,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: {
        create(url, priority) {
          const socket = factory.create(url, priority);
          if (attempt === 1) {
            void socket.dialStarted?.then(() => {
              const first = FakeNativeWebSocket.instances.find(
                (native) => native.url === url,
              );
              if (!first) throw new Error("missing initial relay socket");
              first.fireClose(1006, "network");
            });
          } else queued.resolve();
          return socket;
        },
      },
      requestId: () => crypto.randomUUID(),
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
    });
    const stream = session.subscribe("chat.subscribe", {
      epicId: "remote-task",
      chatId: hostId,
    });
    stream.onStatusChange((status) => {
      if (status === "reconnecting") failed.resolve();
    });
    return { session, failed: failed.promise, queued: queued.promise };
  });

  try {
    await Promise.all(remotes.map((remote) => remote.failed));
    await vi.advanceTimersByTimeAsync(RECONNECT_INITIAL_BACKOFF_MS);
    retry.resolve();
    await Promise.all(remotes.map((remote) => remote.queued));
    const busy = hostDialGate.stats();
    expect(busy.connecting + busy.queued).toBe(remotes.length);
    const selectedAt = Date.now();
    const requests = [
      "epic.status.subscribe",
      "epic.state.subscribe",
      "chat.subscribe",
    ].map((method) =>
      factory.create(`ws://localhost/${method}`, dialPriorityForMethod(method)),
    );
    const started = Promise.all(
      requests.map(async (request) => {
        if (!request.dialStarted) throw new Error("missing dial signal");
        await request.dialStarted;
        return Date.now() - selectedAt;
      }),
    );
    // Even a foreground FIFO backlog can drain in two relay timeout waves.
    await vi.advanceTimersByTimeAsync(2 * RELAY_DIAL_TIMEOUT_MS);
    const waits = await started;
    for (const request of requests) request.close(1000, "done");
    console.info("relay retry probe", { busy, waits });
    expect(waits).toEqual([0, 0, 0]);
  } finally {
    for (const { session } of remotes) session.close();
    await settleNoise();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeNativeWebSocket.instances.length = 0;
  }
});
