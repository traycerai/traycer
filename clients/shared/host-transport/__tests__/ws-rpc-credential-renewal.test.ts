import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MutableBearerLease,
  type OpenFrameBearerSource,
} from "../../auth/bearer-source";
import { processReleasedHosts } from "../released-sign-on";
import { NO_TRANSPORT_EVIDENCE } from "../../host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "../../test-fixtures/client-identity";
import {
  FakeNativeWebSocket,
  NEVER_MS,
} from "../../test-fixtures/dial-gate-harness";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import { echoRegistry } from "./__fixtures__/echo-registry";
import { createWhatwgWebSocketFactory } from "../whatwg-ws-factory";
import { WsRpcClient } from "../ws-rpc-client";
import { UNARY_CAPABILITY_PERSISTENT_SESSION } from "@traycer/protocol/framework/index";

const USER_ID = "credential-renewal-user";

function fieldOf(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function frameOf(raw: string): object {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("the RPC frame was not an object");
  return parsed;
}

async function openPersistentEchoSession(
  client: WsRpcClient<typeof echoRegistry>,
  lease: OpenFrameBearerSource,
): Promise<FakeNativeWebSocket> {
  const initialCall = client.request(
    "host.echo",
    { message: "initial request" },
    {
      idempotencyKey: null,
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
      authority: {
        endpoint: {
          hostId: mockLocalHostEntry.hostId,
          websocketUrl: mockLocalHostEntry.websocketUrl,
        },
        bearer: lease,
        abortSignal: new AbortController().signal,
      },
    },
  );
  await vi.waitFor(() => expect(FakeNativeWebSocket.instances).toHaveLength(1));
  const socket = FakeNativeWebSocket.instances[0];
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
  socket.fireMessage(
    JSON.stringify({
      kind: "response",
      requestId: fieldOf(initialRequest, "requestId"),
      method: fieldOf(initialRequest, "method"),
      schemaVersion: fieldOf(initialRequest, "schemaVersion"),
      result: { echoed: "initial request" },
      error: null,
    }),
  );
  await expect(initialCall).resolves.toEqual({ echoed: "initial request" });
  return socket;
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

  it("does not send a renewal probe after the persistent session was released during bearer lookup", async () => {
    const lease = new MutableBearerLease("sign-in-token", USER_ID);
    let holdLookup = false;
    let announceLookupStarted: () => void = () => undefined;
    const lookupStarted = new Promise<void>((resolve) => {
      announceLookupStarted = resolve;
    });
    const lookup: {
      finish: ((bearer: OpenFrameBearerSource | null) => void) | null;
    } = { finish: null };
    const client = new WsRpcClient<typeof echoRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: echoRegistry,
      requestId: () => "credential-renewal-request",
      webSocketFactory: createWhatwgWebSocketFactory(),
      dialTimeoutMs: NEVER_MS,
      frameTimeoutMs: NEVER_MS,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
      hostBearerFor: (_hostId, signIn) => {
        if (!holdLookup) return Promise.resolve(signIn);
        announceLookupStarted();
        return new Promise((resolve) => {
          lookup.finish = resolve;
        });
      },
      credentialRenewalProbe: (send) =>
        send("host.echo", { message: "renewal probe" }),
    });
    const socket = await openPersistentEchoSession(client, lease);

    holdLookup = true;
    const renewal = client.renewSessionCredentials(
      mockLocalHostEntry.hostId,
      () => lease,
    );
    await lookupStarted;
    client.releaseIdleLocalSessions();
    expect(socket.closed).not.toBeNull();
    if (lookup.finish === null) throw new Error("bearer lookup did not start");
    lookup.finish(new MutableBearerLease("renewed-host-token", USER_ID));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);
    await renewal;

    expect(socket.sent).toHaveLength(2);
  });

  it.each([
    { account: "another person", userId: "other-user" },
    { account: "signed out", userId: null },
  ])(
    "does not probe the old session when sign-in changes to $account during bearer lookup",
    async ({ userId }) => {
      const lease = new MutableBearerLease("sign-in-token", USER_ID);
      let holdLookup = false;
      let announceLookupStarted: () => void = () => undefined;
      const lookupStarted = new Promise<void>((resolve) => {
        announceLookupStarted = resolve;
      });
      const lookup: {
        finish: ((bearer: OpenFrameBearerSource | null) => void) | null;
      } = { finish: null };
      const client = new WsRpcClient<typeof echoRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: echoRegistry,
        requestId: () => "credential-renewal-request",
        webSocketFactory: createWhatwgWebSocketFactory(),
        dialTimeoutMs: NEVER_MS,
        frameTimeoutMs: NEVER_MS,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
        hostBearerFor: (_hostId, signIn) => {
          if (!holdLookup) return Promise.resolve(signIn);
          announceLookupStarted();
          return new Promise((resolve) => {
            lookup.finish = resolve;
          });
        },
        credentialRenewalProbe: (send) =>
          send("host.echo", { message: "renewal probe" }),
      });
      const socket = await openPersistentEchoSession(client, lease);
      let activeSignIn: OpenFrameBearerSource | null = lease;

      holdLookup = true;
      const renewal = client.renewSessionCredentials(
        mockLocalHostEntry.hostId,
        () => activeSignIn,
      );
      await lookupStarted;
      activeSignIn =
        userId === null
          ? null
          : new MutableBearerLease("next-sign-in-token", userId);
      if (lookup.finish === null)
        throw new Error("bearer lookup did not start");
      lookup.finish(new MutableBearerLease("renewed-host-token", USER_ID));
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.sent).toHaveLength(2);
      expect(FakeNativeWebSocket.instances).toHaveLength(1);
      await renewal;
    },
  );
});
