import { afterEach, describe, expect, it, vi } from "vitest";
import { clientStreamFatalErrorFrameSchema } from "@traycer/protocol/framework/stream-ws-protocol";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { resetStreamMethodSupportMemo } from "../stream-method-support-registry";
import type { IStreamSession } from "../i-stream-session";
import { WsStreamClient } from "../ws-stream-client";
import {
  completeHandshake,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
  type StubStreamWebSocket,
} from "../__testing__/stub-stream-socket";

const SUBSCRIBE_PARAMS = { initialAttentionLimit: 1, initialRecentLimit: 1 };
const METHOD = "host.notifications.feed.subscribe";
const WAIT = { timeout: 2_000, interval: 10 };
const sessions: IStreamSession[] = [];
const clients: Array<WsStreamClient<typeof hostStreamRpcRegistry>> = [];

function makeClientWithSockets(): {
  readonly client: WsStreamClient<typeof hostStreamRpcRegistry>;
  readonly sockets: StubStreamWebSocket[];
} {
  const { factory, sockets } = makeStubSocketFactory();
  const client = makeStubSocketStreamClient(factory);
  clients.push(client);
  return { client, sockets };
}

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  for (const client of clients.splice(0)) client.close("test-done");
  resetStreamMethodSupportMemo();
});

describe("WsStreamClient terminal INCOMPATIBLE refusal", () => {
  it("records unsupported, removes its predicted version, notifies listeners, and accepts a later acknowledged manifest", async () => {
    const { client, sockets } = makeClientWithSockets();
    const observed: string[] = [];
    const unsubscribe = client.subscribeMethodSupport(() => {
      observed.push(client.getMethodSupport(METHOD));
    });
    const session = client.subscribe(METHOD, SUBSCRIBE_PARAMS);
    sessions.push(session);

    await vi.waitFor(() => expect(sockets).toHaveLength(1), WAIT);
    const initialSocket = sockets[0];
    if (initialSocket === undefined) throw new Error("Missing initial socket");
    completeHandshake(initialSocket);
    expect(client.getMethodSupport(METHOD)).toBe("supported");
    expect(client.getMethodSchemaVersion(METHOD)).not.toBeNull();
    expect(observed).toContain("supported");
    const notificationsBeforeRefusal = observed.length;

    initialSocket.fireText(
      clientStreamFatalErrorFrameSchema.parse({
        kind: "fatalError",
        details: {
          code: "INCOMPATIBLE",
          reason: "The host cannot open this stream",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      }),
    );

    expect(client.getMethodSupport(METHOD)).toBe("unsupported");
    expect(client.getMethodSchemaVersion(METHOD)).toBeNull();
    expect(observed.slice(notificationsBeforeRefusal)).toContain("unsupported");

    const replacement = client.subscribe(METHOD, SUBSCRIBE_PARAMS);
    sessions.push(replacement);
    await vi.waitFor(() => expect(sockets).toHaveLength(2), WAIT);
    const replacementSocket = sockets[1];
    if (replacementSocket === undefined)
      throw new Error("Missing replacement socket");
    completeHandshake(replacementSocket);

    expect(client.getMethodSupport(METHOD)).toBe("supported");
    expect(client.getMethodSchemaVersion(METHOD)).not.toBeNull();
    unsubscribe();
  });

  it("does not record a retryable UNAUTHORIZED refusal as unsupported", async () => {
    const { client, sockets } = makeClientWithSockets();
    const session = client.subscribe(METHOD, SUBSCRIBE_PARAMS);
    sessions.push(session);
    await vi.waitFor(() => expect(sockets).toHaveLength(1), WAIT);
    const initialSocket = sockets[0];
    if (initialSocket === undefined) throw new Error("Missing initial socket");
    completeHandshake(initialSocket);
    expect(client.getMethodSupport(METHOD)).toBe("supported");

    initialSocket.fireText(
      clientStreamFatalErrorFrameSchema.parse({
        kind: "fatalError",
        details: {
          code: "UNAUTHORIZED",
          reason: "The host is retrying authentication",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        },
      }),
    );

    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(1), WAIT);
    expect(client.getMethodSupport(METHOD)).not.toBe("unsupported");
  });
});
