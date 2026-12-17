import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "../../host-client/host-directory";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../ws-factory";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../ws-stream-factory";
import { WsStreamClient } from "../ws-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

/**
 * A socket the test drives by hand, under a real `WsStreamClient`: for
 * asserting what the transport actually sends across a drop and its redial.
 */
export class StubStreamWebSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  readonly textSent: string[] = [];
  /** Every frame in send order: a text envelope, then its binary payload. */
  readonly wire: Array<string | Uint8Array> = [];

  send(data: string | Uint8Array): void {
    this.wire.push(data);
    if (typeof data === "string") {
      this.textSent.push(data);
    }
  }

  close(_code: number, _reason: string): void {}

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireText(data: unknown): void {
    this.onmessage?.({ type: "text", data: JSON.stringify(data) });
  }

  fireBinary(data: Uint8Array): void {
    this.onmessage?.({ type: "binary", data });
  }

  fireClose(code: number, reason: string): void {
    this.onclose?.({ code, reason, wasClean: false });
  }
}

export function makeStubSocketFactory(): {
  readonly factory: IStreamWebSocketFactory;
  readonly sockets: StubStreamWebSocket[];
} {
  const sockets: StubStreamWebSocket[] = [];
  return {
    factory: {
      create(): StreamWebSocketLike {
        const socket = new StubStreamWebSocket();
        sockets.push(socket);
        return socket;
      },
    },
    sockets,
  };
}

export function makeStubSocketStreamClient(
  factory: IStreamWebSocketFactory,
): WsStreamClient<typeof hostStreamRpcRegistry> {
  return makeStubSocketStreamClientAtEndpoint(
    factory,
    () => mockLocalHostEntry,
  );
}

export function makeStubSocketStreamClientAtEndpoint(
  factory: IStreamWebSocketFactory,
  endpoint: () => HostDirectoryEntry,
): WsStreamClient<typeof hostStreamRpcRegistry> {
  const user = createAuthenticatedUserFixture(undefined);
  const context = createRequestContext({
    identity: identityFromAuthenticatedUser(user),
    bearerToken: "token",
    origin: "renderer",
    connectionId: undefined,
    operationId: undefined,
    externalAbortSignal: undefined,
    cloudAuthorized: true,
  });
  return new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint,
    hostId: mockLocalHostEntry.hostId,
    bearer: () => context.credentials,
    userId: context.identity.userId,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: factory,
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
}

/** Mirrors the host: echo the client's own manifest so the method negotiates. */
export function completeHandshake(socket: StubStreamWebSocket): void {
  socket.fireOpen();
  const open = JSON.parse(socket.textSent[0]) as {
    readonly manifest: Record<string, { major: number; minor: number }>;
  };
  socket.fireText({ kind: "openAck", manifest: open.manifest });
}

/**
 * {@link completeHandshake} for a host that serves `method` at exactly
 * `served`, whatever the client's own latest is: the client declares the lower
 * minor of the two, so this is how a test opens a stream at an older line.
 */
export function completeHandshakeServing(
  socket: StubStreamWebSocket,
  method: string,
  served: { readonly major: number; readonly minor: number },
): void {
  socket.fireOpen();
  const open = JSON.parse(socket.textSent[0]) as {
    readonly manifest: Record<string, { major: number; minor: number }>;
  };
  socket.fireText({
    kind: "openAck",
    manifest: { ...open.manifest, [method]: served },
  });
}

export function subscribeFrame(
  socket: StubStreamWebSocket,
): Record<string, unknown> {
  const raw = socket.textSent[1];
  if (raw === undefined) throw new Error("no subscribe frame was sent");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("subscribe frame was not an object");
  }
  return parsed as Record<string, unknown>;
}

export function subscribeParams(
  socket: StubStreamWebSocket,
): Record<string, unknown> {
  const params = subscribeFrame(socket).params;
  if (typeof params !== "object" || params === null) {
    throw new Error("subscribe frame carried no params");
  }
  return params as Record<string, unknown>;
}
