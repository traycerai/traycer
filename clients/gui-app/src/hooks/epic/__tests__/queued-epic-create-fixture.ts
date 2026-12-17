import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import {
  createRetryingMessenger,
  type TransportRetryPolicy,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import {
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  type ClientFrame,
  type HostFrame,
} from "@traycer/protocol/framework/ws-protocol";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "@traycer-clients/shared/host-transport/ws-factory";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  HostRequestOptions,
  IHostMessenger,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";

export class CreateMutationSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sentFrames: ClientFrame[] = [];
  readonly closeCalls: Array<{
    readonly code: number;
    readonly reason: string;
  }> = [];
  private readonly sendWaiters: Array<(frame: ClientFrame) => void> = [];

  send(data: string): void {
    const frame = JSON.parse(data) as ClientFrame;
    this.sentFrames.push(frame);
    this.sendWaiters.shift()?.(frame);
  }

  close(code: number, reason: string): void {
    this.closeCalls.push({ code, reason });
    this.onclose?.({ code, reason, wasClean: true });
  }

  drop(): void {
    this.onclose?.({
      code: 1006,
      reason: "test transport drop",
      wasClean: false,
    });
  }

  nextSend(): Promise<ClientFrame> {
    return new Promise((resolve) => this.sendWaiters.push(resolve));
  }

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireMessage(frame: HostFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

export interface QueuedEpicRequest {
  readonly method: string;
  readonly params: unknown;
  readonly completion: Promise<unknown>;
}

export interface QueuedEpicRequester {
  readonly requester: HostClient<typeof hostRpcRegistry>;
  readonly messenger: IHostMessenger<HostRpcRegistry>;
  readonly switchUser: (userId: string) => void;
  readonly nextSocket: () => Promise<CreateMutationSocket>;
  readonly sockets: () => readonly CreateMutationSocket[];
  readonly requestCompletions: () => readonly QueuedEpicRequest[];
  readonly nextRequest: (method: string) => Promise<QueuedEpicRequest>;
  readonly onRequest: (
    listener: (request: QueuedEpicRequest) => void,
  ) => () => void;
  readonly releaseIdle: () => void;
}

export function createQueuedEpicRequesterForIdentity(input: {
  readonly hostId: string;
  readonly userId: string | null;
  readonly retryPolicy: TransportRetryPolicy | null;
  readonly cancelHostScope?: (hostId: string | null) => Promise<void>;
}): QueuedEpicRequester {
  const sockets: CreateMutationSocket[] = [];
  const allSockets: CreateMutationSocket[] = [];
  const socketWaiters: Array<(socket: CreateMutationSocket) => void> = [];
  const webSocketFactory: IWebSocketFactory = {
    create: () => {
      const socket = new CreateMutationSocket();
      allSockets.push(socket);
      const waiter = socketWaiters.shift();
      if (waiter === undefined) sockets.push(socket);
      else waiter(socket);
      return socket;
    },
  };
  const transport = new WsRpcClient<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    clientIdentity: TEST_CLIENT_IDENTITY,
    requestId: (() => {
      let requestId = 0;
      return () => `queued-create-${(requestId += 1)}`;
    })(),
    webSocketFactory,
    dialTimeoutMs: 10_000,
    frameTimeoutMs: 10_000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  const messenger: IHostMessenger<HostRpcRegistry> =
    input.retryPolicy === null
      ? transport
      : createRetryingMessenger<HostRpcRegistry>(transport, input.retryPolicy);
  const requestCompletions: QueuedEpicRequest[] = [];
  const requestListeners = new Set<(request: QueuedEpicRequest) => void>();
  const requestWaiters: Array<{
    readonly method: string;
    readonly resolve: (request: QueuedEpicRequest) => void;
  }> = [];
  const observeRequest = (
    method: string,
    params: unknown,
    completion: Promise<unknown>,
  ): void => {
    const request = { method, params, completion };
    requestCompletions.push(request);
    for (const listener of requestListeners) listener(request);
    for (let index = requestWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = requestWaiters[index];
      if (waiter.method === method) {
        requestWaiters.splice(index, 1);
        waiter.resolve(request);
      }
    }
  };
  const observedMessenger: IHostMessenger<HostRpcRegistry> = {
    request: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
      const completion = messenger.request(method, params, options);
      observeRequest(method, params, completion);
      return completion;
    },
    requestWithResponseTimeout: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      responseTimeoutMs: number,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
      const completion = messenger.requestWithResponseTimeout(
        method,
        params,
        responseTimeoutMs,
        options,
      );
      observeRequest(method, params, completion);
      return completion;
    },
  };
  const entry = { ...mockLocalHostEntry, hostId: input.hostId };
  const spine = new HostClient({
    registry: hostRpcRegistry,
    messenger: observedMessenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: {
      invalidateHostScope: () => undefined,
      ...(input.cancelHostScope === undefined
        ? {}
        : { cancelHostScope: input.cancelHostScope }),
    },
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
  });
  const switchUser = (userId: string | null): void => {
    const base = createAuthenticatedUserFixture(undefined);
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        ...(userId === null
          ? {}
          : { user: { ...base, user: { ...base.user, id: userId } } }),
        bearerToken:
          userId === null ? "mutation-test-token" : `token-${userId}`,
      }),
    );
  };
  switchUser(input.userId);
  return {
    requester: spine.createRequester(entry),
    messenger: observedMessenger,
    switchUser,
    sockets: () => allSockets,
    requestCompletions: () => requestCompletions,
    onRequest: (listener) => {
      requestListeners.add(listener);
      return () => {
        requestListeners.delete(listener);
      };
    },
    releaseIdle: () => transport.releaseIdleLocalSessions(),
    nextRequest: (method) => {
      const existing = requestCompletions.find(
        (request) => request.method === method,
      );
      return existing === undefined
        ? new Promise((resolve) => requestWaiters.push({ method, resolve }))
        : Promise.resolve(existing);
    },
    nextSocket: () => {
      const existing = sockets.shift();
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => socketWaiters.push(resolve));
    },
  };
}

export function createQueuedEpicRequester(
  retryPolicy: TransportRetryPolicy | null,
) {
  return createQueuedEpicRequesterForIdentity({
    hostId: "host-1",
    userId: null,
    retryPolicy,
  });
}

export function acceptedCreateOpenAck(): HostFrame {
  const manifest = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  return {
    kind: "openAck",
    manifest: manifest.manifest,
    optionalManifest: manifest.optionalManifest,
    capabilities: [
      UNARY_CAPABILITY_PERSISTENT_SESSION,
      UNARY_CAPABILITY_IDEMPOTENCY_KEY,
    ],
  };
}

export async function writeOpen(socket: CreateMutationSocket): Promise<void> {
  const openWritten = socket.nextSend();
  socket.fireOpen();
  const frame = await openWritten;
  if (frame.kind !== "open") throw new Error("expected the actual OPEN frame");
}
