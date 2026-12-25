import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  createFakeAuthorityClock,
  createTestAuthority,
} from "../../host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "../../host-selection/in-process-selection-authority";
import { SelectionEvidenceKernel } from "../../host-selection/selection-evidence-kernel";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  RETURN_TO_TARGET_STABILITY_MS,
  silentAuthorityLog,
} from "../../host-selection/selection-authority-engine";
import { POOL_HOST_ID } from "../../host-client/host-directory";
import {
  NO_TRANSPORT_EVIDENCE,
  type TransportEvidenceReporter,
} from "@traycer-clients/shared/host-selection/transport-evidence";
import type {
  SelectionIncompatibility,
  SelectionTransportKind,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CURRENT_CLIENT_COMPATIBILITY_EPOCH } from "@traycer/protocol/framework/index";
import {
  defineFallbackMethodDegrade,
  defineFloorAwareVersionedRpcRegistry,
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
  defineVersionedRpcRegistry,
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  HostMethodVersionUnsatisfiedError,
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  mayHaveReachedHost,
  RetryableTransportError,
  type HostRequestAuthority,
  type IHostMessenger,
  type RequestOfMethod,
  type RequiredHostMethodVersion,
  type ResponseOfMethod,
} from "../host-messenger";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import type { OpenFrameBearerSource } from "@traycer-clients/shared/auth/bearer-source";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
  type RequestContext,
} from "@traycer/protocol/auth/request-context";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "../ws-factory";
import type { DialPriority } from "../dial-priority";
import {
  HOST_POST_OPEN_ATTESTATION_WINDOW_MS,
  WsRpcClient,
} from "../ws-rpc-client";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "../negotiated-manifest-registry";
import { createAuthAwareMessenger } from "../auth-aware-messenger";
import { createRetryingMessenger } from "../retrying-messenger";
import { localShutdownRefusalSource } from "../local-shutdown-refusal";
import {
  CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
  type ClientFrame,
  type ClientOpenFrame,
  type ClientRequestFrame,
  type ClientFatalErrorFrame,
  type HostFrame,
  type HostResponseFrame,
  type HostOpenAckFrame,
} from "@traycer/protocol/framework/ws-protocol";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  admitTaggedLoopbackOpen,
  CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE,
  TAGGED_HOST_ADMISSION_FIXTURES,
} from "@traycer-clients/shared/test-fixtures/tagged-host-admission";
import {
  createHostRpcTierPlan,
  decideHostRpcDispatch,
  HOST_UNARY_RPC_ROUTES,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import { wasUpdateRestartRefusedBeforeEntry } from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { epicPreviewArchivedBotsV10 } from "@traycer/protocol/host/epic/archived-bot-preview";
import {
  epicPreviewArchivedThreadsV10,
  previewArchivedThreadsAnswerForRequest,
  previewArchivedThreadsRequestSchema,
} from "@traycer/protocol/host/epic/archived-thread-preview";
import type { HostToken } from "@traycer-clients/shared/auth/host-token-store";
import type {
  HostTokenMintFailure,
  HostTokenMintOutcome,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  hostTokenBearerFor,
  trackHostTokenMints,
} from "@traycer-clients/shared/auth/host-token-lease";
import {
  createReleasedHostMemory,
  heldTokenRefused,
  signInForLocalRow,
  type ReleasedSignOnRow,
} from "../released-sign-on";
import type { HostTokenAccess } from "@traycer-clients/shared/auth/host-token-lease";

const echoV10 = defineRpcContract({
  method: "host.echo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ message: z.string() }),
  responseSchema: z.object({ echoed: z.string() }),
});

const statusV10 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ ready: z.boolean() }),
});

const testRegistry = defineVersionedRpcRegistry({
  "host.echo": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: echoV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.status": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: statusV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
});

type RecordedSocket = {
  readonly url: string;
  readonly socket: StubWebSocket;
  readonly sent: ClientFrame[];
  readonly priority: DialPriority;
};

class StubWebSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sent: string[] = [];
  closed: { readonly code: number; readonly reason: string } | null = null;
  readonly sentFrames: ClientFrame[] = [];
  /**
   * Opt-in model of the platform failing a handshake that is cancelled: a
   * `close()` while still connecting delivers `error`, then `close`.
   */
  failsHandshakeWhenClosed = false;
  private hasOpened = false;
  private readonly sendWaiters: Array<() => void> = [];

  send(data: string): void {
    this.sent.push(data);
    this.sentFrames.push(JSON.parse(data) as ClientFrame);
    const waiters = this.sendWaiters.splice(0, this.sendWaiters.length);
    for (const resolve of waiters) {
      resolve();
    }
  }

  nextSend(): Promise<void> {
    return new Promise((resolve) => {
      this.sendWaiters.push(resolve);
    });
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
    if (this.failsHandshakeWhenClosed && !this.hasOpened) {
      this.fireError("handshake cancelled");
      this.fireClose(1006, "handshake cancelled", false);
    }
  }

  fireOpen(): void {
    this.hasOpened = true;
    if (this.onopen !== null) {
      this.onopen({ type: "open" });
    }
  }

  fireMessage(frame: HostFrame): void {
    if (this.onmessage !== null) {
      this.onmessage({ data: JSON.stringify(frame) });
    }
  }

  fireRawMessage(raw: string): void {
    if (this.onmessage !== null) {
      this.onmessage({ data: raw });
    }
  }

  fireError(message: string): void {
    if (this.onerror !== null) {
      this.onerror({ message });
    }
  }

  fireClose(code: number, reason: string, wasClean: boolean): void {
    if (this.onclose !== null) {
      this.onclose({ code, reason, wasClean });
    }
  }
}

function makeFactory(): {
  readonly factory: IWebSocketFactory;
  readonly sockets: RecordedSocket[];
  readonly nextSocket: () => Promise<void>;
} {
  const sockets: RecordedSocket[] = [];
  const socketWaiters: Array<() => void> = [];
  const factory: IWebSocketFactory = {
    create(url: string, priority: DialPriority): WebSocketLike {
      const socket = new StubWebSocket();
      sockets.push({ url, socket, sent: socket.sentFrames, priority });
      const waiters = socketWaiters.splice(0, socketWaiters.length);
      for (const resolve of waiters) {
        resolve();
      }
      return socket;
    },
  };
  return {
    factory,
    sockets,
    nextSocket(): Promise<void> {
      return new Promise((resolve) => {
        socketWaiters.push(resolve);
      });
    },
  };
}

function authorityForToken(token: string | null): HostRequestAuthority {
  return authorityForBearer(new MutableBearerLease(token ?? "", "test-user"));
}

function authorityForBearer(
  bearer: HostRequestAuthority["bearer"],
): HostRequestAuthority {
  return {
    endpoint: {
      hostId: mockLocalHostEntry.hostId,
      websocketUrl: mockLocalHostEntry.websocketUrl,
    },
    bearer,
    abortSignal: new AbortController().signal,
  };
}

class BoundWsRpcClient<Registry extends VersionedRpcRegistry> {
  constructor(
    private readonly inner: WsRpcClient<Registry>,
    private readonly authority: HostRequestAuthority,
  ) {}

  request<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.inner.request(method, params, {
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
      idempotencyKey: null,
      authority: this.authority,
    });
  }

  requestRequiringHostMethodVersion<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    requiredHostMethodVersion: RequiredHostMethodVersion,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.inner.request(method, params, {
      replayMustBeKeyed: false,
      requiredHostMethodVersion,
      idempotencyKey: null,
      authority: this.authority,
    });
  }

  requestWithResponseTimeout<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    responseTimeoutMs: number,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.inner.requestWithResponseTimeout(
      method,
      params,
      responseTimeoutMs,
      {
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
        authority: this.authority,
      },
    );
  }
}

function makeClient(options: {
  readonly factory: IWebSocketFactory;
  readonly authToken: string | null;
  readonly requestId: string;
  readonly dialTimeoutMs: number;
  readonly frameTimeoutMs: number;
  /**
   * `undefined` means `0` - no post-send attestation grace, so a response-wait
   * timeout fails the call the moment the caller's deadline expires. Tests that
   * exercise the grace pass a window explicitly.
   */
  readonly hostAttestationWindowMs: number | undefined;
}): BoundWsRpcClient<typeof testRegistry> {
  const inner = new WsRpcClient<typeof testRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: testRegistry,
    requestId: () => options.requestId,
    webSocketFactory: options.factory,
    dialTimeoutMs: options.dialTimeoutMs,
    frameTimeoutMs: options.frameTimeoutMs,
    hostAttestationWindowMs: options.hostAttestationWindowMs ?? 0,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  return new BoundWsRpcClient(inner, authorityForToken(options.authToken));
}

const RELEASED_TEST_USER = "released-test-user";
const RELEASED_TEST_HOST = mockLocalHostEntry.hostId;
const RELEASED_TEST_SIGN_IN = "released-test-sign-in";
const RELEASED_WAIT = { interval: 10 };

function mutableTokenAccess(
  initial: HostToken | null,
  outcomes: HostTokenMintOutcome[],
): {
  readonly access: HostTokenAccess;
  readonly setCurrent: (token: HostToken | null) => void;
  readonly mintAttempts: () => number;
} {
  let current = initial;
  let lastFailure: HostTokenMintFailure | null = null;
  let mintAttempts = 0;
  return {
    access: {
      current: () => current,
      loaded: () => true,
      whenLoaded: () => Promise.resolve(),
      obtain: async () => {
        mintAttempts += 1;
        const outcome =
          outcomes.shift() ??
          ({ kind: "unavailable", detail: "authn offline" } as const);
        if (outcome.kind === "ok") current = outcome.token;
        lastFailure = outcome.kind === "ok" ? null : outcome.kind;
        return outcome;
      },
      lastFailureOf: () => lastFailure,
    },
    setCurrent: (token) => {
      current = token;
    },
    mintAttempts: () => mintAttempts,
  };
}

function makeReleasedUnaryRig(input: {
  readonly row: ReleasedSignOnRow;
  readonly initialToken: HostToken | null;
  readonly outcomes: HostTokenMintOutcome[];
  readonly hostAttestationWindowMs?: number;
  readonly runningHostMintFor?: (
    hostId: string,
  ) => Promise<OpenFrameBearerSource | null> | null;
}) {
  const mutable = mutableTokenAccess(input.initialToken, input.outcomes);
  const hosts = createReleasedHostMemory();
  const tokens = trackHostTokenMints(mutable.access, hosts);
  const { factory, sockets } = makeFactory();
  const callerLifetime = new AbortController();
  let requestNumber = 0;
  let doorRefusals = 0;
  const client = new WsRpcClient<typeof testRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: testRegistry,
    requestId: () => {
      requestNumber += 1;
      return `req-released-${requestNumber}`;
    },
    webSocketFactory: factory,
    dialTimeoutMs: 1_000,
    frameTimeoutMs: 1_000,
    hostAttestationWindowMs: input.hostAttestationWindowMs ?? 0,
    evidence: NO_TRANSPORT_EVIDENCE,
    hostBearerFor: hostTokenBearerFor(tokens, () => undefined),
    ...(input.runningHostMintFor === undefined
      ? {}
      : { runningHostMintFor: input.runningHostMintFor }),
    releasedSignOnFor: signInForLocalRow(() => input.row, null, tokens),
    releasedHosts: hosts,
    doorFor: () => ({
      refused: () => {
        doorRefusals += 1;
      },
      admitted: () => () => undefined,
    }),
    heldTokenRefusedFor: (_authority, presented, instance) =>
      heldTokenRefused(tokens, RELEASED_TEST_USER, instance, presented),
    forgetHeldRefusalFor: () =>
      tokens.forgetHeldRefused(RELEASED_TEST_USER, RELEASED_TEST_HOST),
  });
  const authority = {
    ...authorityForBearer(
      new MutableBearerLease(RELEASED_TEST_SIGN_IN, RELEASED_TEST_USER),
    ),
    abortSignal: callerLifetime.signal,
  };
  return {
    client,
    sockets,
    tokens,
    hosts,
    doorRefusals: () => doorRefusals,
    mintAttempts: mutable.mintAttempts,
    setCurrent: mutable.setCurrent,
    callerSignal: callerLifetime.signal,
    abortCaller: () => callerLifetime.abort(),
    start: async (responseTimeoutMs: number | undefined) => {
      const previousCount = sockets.length;
      const requestOptions = {
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
        authority,
      } as const;
      const pending =
        responseTimeoutMs === undefined
          ? client.request("host.status", {}, requestOptions)
          : client.requestWithResponseTimeout(
              "host.status",
              {},
              responseTimeoutMs,
              requestOptions,
            );
      await vi.waitFor(
        () => expect(sockets).toHaveLength(previousCount + 1),
        RELEASED_WAIT,
      );
      const recorded = sockets[previousCount];
      if (recorded === undefined) throw new Error("unary socket missing");
      const openSent = recorded.socket.nextSend();
      recorded.socket.fireOpen();
      await openSent;
      const sentOpen = recorded.sent[0];
      if (sentOpen === undefined) throw new Error("unary open missing");
      return {
        pending,
        recorded,
        socket: recorded.socket,
        open: expectOpenFrame(sentOpen),
      };
    },
  };
}

async function socketAfter(
  sockets: readonly RecordedSocket[],
  index: number,
): Promise<RecordedSocket> {
  await vi.waitFor(
    () => expect(sockets.length).toBeGreaterThan(index),
    RELEASED_WAIT,
  );
  const recorded = sockets[index];
  if (recorded === undefined) throw new Error("expected unary socket");
  return recorded;
}

async function openRecordedSocket(recorded: RecordedSocket): Promise<{
  readonly socket: StubWebSocket;
  readonly open: ClientOpenFrame;
}> {
  const openSent = recorded.socket.nextSend();
  recorded.socket.fireOpen();
  await openSent;
  const sentOpen = recorded.sent[0];
  if (sentOpen === undefined) throw new Error("unary open missing");
  return { socket: recorded.socket, open: expectOpenFrame(sentOpen) };
}

async function completeReleasedStatusCall(
  recorded: RecordedSocket,
  pending: Promise<{ readonly ready: boolean }>,
): Promise<void> {
  const requestSent = recorded.socket.nextSend();
  recorded.socket.fireMessage(
    openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
  );
  await requestSent;
  const sentRequest = recorded.sent[1];
  if (sentRequest === undefined) throw new Error("unary request missing");
  const request = expectRequestFrame(sentRequest);
  recorded.socket.fireMessage({
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result: { ready: true },
    error: null,
  });
  await expect(pending).resolves.toEqual({ ready: true });
}

function doorFatal(
  doorReason:
    | "not_admitted"
    | "owner_sign_in"
    | "not_provisioned"
    | "registering"
    | "token_expired",
  reason: string,
  retryable: boolean,
): HostFrame {
  return {
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason,
      doorReason,
      retryable,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

async function expectPostOpenTimeoutRecovery(fatal: HostFrame): Promise<void> {
  const { factory, sockets } = makeFactory();
  let requestNumber = 0;
  const raw = new WsRpcClient<typeof testRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: testRegistry,
    requestId: () => {
      requestNumber += 1;
      return `req-post-open-${requestNumber}`;
    },
    webSocketFactory: factory,
    dialTimeoutMs: 1_000,
    frameTimeoutMs: 1_000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  const authCalls = { count: 0 };
  const authAware = createAuthAwareMessenger<typeof testRegistry>(
    raw,
    {
      revalidateExpectedBearer: async () => {
        authCalls.count += 1;
        return "rotated";
      },
    },
    "always",
  );
  const client = createRetryingMessenger<typeof testRegistry>(authAware, {
    maxRetries: 1,
    initialDelayMs: 0,
    maxDelayMs: 0,
    sleep: () => Promise.resolve(),
    random: () => 0,
  });
  const authority = authorityForToken("token-abc");

  const pending = client.request(
    "host.echo",
    { message: "hi" },
    {
      idempotencyKey: null,
      authority: authority,
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
    },
  );
  await flush();
  sockets[0].socket.fireOpen();
  await flush();
  sockets[0].socket.fireMessage(
    openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
  );
  await flush();
  expect(expectRequestFrame(sockets[0].sent[1])).toBeDefined();

  // The client locally sent its request after receiving the buffered openAck,
  // but this fatal is host attestation that the host timed out first and never
  // dispatched it. That makes a fresh attempt safe even for non-idempotent RPCs.
  sockets[0].socket.fireMessage(fatal);
  for (let attempt = 0; attempt < 10 && sockets.length < 2; attempt += 1) {
    await flush();
  }
  expect(sockets).toHaveLength(2);
  expect(authCalls.count).toBe(0);

  sockets[1].socket.fireOpen();
  await flush();
  sockets[1].socket.fireMessage(
    openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
  );
  await flush();
  const replacementRequest = expectRequestFrame(sockets[1].sent[1]);
  sockets[1].socket.fireMessage({
    kind: "response",
    requestId: replacementRequest.requestId,
    method: replacementRequest.method,
    schemaVersion: replacementRequest.schemaVersion,
    result: { echoed: "HI" },
    error: null,
  });

  await expect(pending).resolves.toEqual({ echoed: "HI" });
}

function makeRequestContext(bearer: string): RequestContext {
  const fixture = createAuthenticatedUserFixture(undefined);
  return createRequestContext({
    identity: identityFromAuthenticatedUser(fixture),
    bearerToken: bearer,
    origin: "renderer",
    connectionId: undefined,
    operationId: undefined,
    externalAbortSignal: undefined,
    cloudAuthorized: true,
  });
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function expectOpenFrame(frame: ClientFrame): ClientOpenFrame {
  if (frame.kind !== "open") {
    throw new Error(`Expected open frame, got '${frame.kind}'`);
  }
  return frame;
}

function expectRequestFrame(frame: ClientFrame): ClientRequestFrame {
  if (frame.kind !== "request") {
    throw new Error(`Expected request frame, got '${frame.kind}'`);
  }
  return frame;
}

function expectTerminalFrame(frame: ClientFrame): ClientFatalErrorFrame {
  if (frame.kind !== "fatalError") {
    throw new Error(`Expected fatalError frame, got '${frame.kind}'`);
  }
  return frame;
}

function openAckWithOptionalHostEcho(version: {
  readonly major: number;
  readonly minor: number;
}): HostOpenAckFrame {
  return {
    kind: "openAck",
    manifest: {
      "host.status": { major: 1, minor: 0 },
    },
    optionalManifest: {
      "host.echo": version,
    },
  };
}

function openAckWithOptionalHostEchoAndCapabilities(
  version: {
    readonly major: number;
    readonly minor: number;
  },
  capabilities: readonly string[],
): HostOpenAckFrame {
  return {
    ...openAckWithOptionalHostEcho(version),
    capabilities,
  };
}

function openAckWithOnlyOptionalHostEcho(version: {
  readonly major: number;
  readonly minor: number;
}): HostFrame {
  return {
    kind: "openAck",
    manifest: {},
    optionalManifest: {
      "host.echo": version,
    },
  };
}

/** One recorded call to a `TransportEvidenceReporter` method, keyed by name. */
type RecordedEvidenceCall =
  | {
      readonly method: "sessionEstablished";
      readonly hostId: string;
      readonly sessionId: string;
      readonly transportKind: SelectionTransportKind;
      readonly hostInstanceId?: string;
    }
  | {
      readonly method: "sessionLost";
      readonly hostId: string;
      readonly sessionId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialSuccess";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
      readonly hostInstanceId?: string;
    }
  | {
      readonly method: "reportDialRefusal";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialHostAbsent";
      readonly hostId: string;
      readonly attemptId: string;
      readonly parkId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportHostAbsenceEnded";
      readonly hostId: string;
      readonly parkId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialTimeout";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialIndeterminate";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportCompatVerdict";
      readonly input: {
        readonly hostId: string;
        readonly probedOnSessionId: string | null;
        readonly hostVersion: string | null;
        readonly incompatibility: SelectionIncompatibility | null;
      };
    }
  | {
      readonly method: "reportRestartIntent";
      readonly hostId: string;
      readonly tombstoneId: string;
      readonly expiresAt: number | null;
    }
  | {
      readonly method: "reportFinalStop";
      readonly hostId: string;
      readonly hostInstanceId: string;
    };

/**
 * Records every call a transport makes into a `TransportEvidenceReporter`, in
 * arrival order, so a test can assert on sequences and per-method counts
 * rather than only on the latest call (the shape a plain `vi.fn` gives).
 */
class RecordingEvidence implements TransportEvidenceReporter {
  readonly calls: RecordedEvidenceCall[] = [];

  sessionEstablished(
    hostId: string,
    sessionId: string,
    transportKind: SelectionTransportKind,
    hostInstanceId: string | undefined,
  ): void {
    this.calls.push({
      method: "sessionEstablished",
      hostId,
      sessionId,
      transportKind,
      ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
    });
  }

  sessionLost(
    hostId: string,
    sessionId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "sessionLost",
      hostId,
      sessionId,
      transportKind,
    });
  }

  reportDialSuccess(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
    hostInstanceId: string | undefined,
  ): void {
    this.calls.push({
      method: "reportDialSuccess",
      hostId,
      attemptId,
      transportKind,
      ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
    });
  }

  reportDialRefusal(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialRefusal",
      hostId,
      attemptId,
      transportKind,
    });
  }

  reportDialHostAbsent(
    hostId: string,
    attemptId: string,
    parkId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialHostAbsent",
      hostId,
      attemptId,
      parkId,
      transportKind,
    });
  }

  reportHostAbsenceEnded(
    hostId: string,
    parkId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportHostAbsenceEnded",
      hostId,
      parkId,
      transportKind,
    });
  }

  reportDialTimeout(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialTimeout",
      hostId,
      attemptId,
      transportKind,
    });
  }

  reportDialIndeterminate(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialIndeterminate",
      hostId,
      attemptId,
      transportKind,
    });
  }

  reportCompatVerdict(input: {
    readonly hostId: string;
    readonly probedOnSessionId: string | null;
    readonly hostVersion: string | null;
    readonly incompatibility: SelectionIncompatibility | null;
  }): void {
    this.calls.push({ method: "reportCompatVerdict", input });
  }

  /** Every recorded call for one method name, narrowed to its own shape. */
  callsNamed<Method extends RecordedEvidenceCall["method"]>(
    method: Method,
  ): (RecordedEvidenceCall & { readonly method: Method })[] {
    return this.calls.filter(
      (call): call is RecordedEvidenceCall & { readonly method: Method } =>
        call.method === method,
    );
  }

  reportRestartIntent(
    hostId: string,
    tombstoneId: string,
    expiresAt: number | null,
  ): void {
    this.calls.push({
      method: "reportRestartIntent",
      hostId,
      tombstoneId,
      expiresAt,
    });
  }

  reportFinalStop(hostId: string, hostInstanceId: string): void {
    this.calls.push({ method: "reportFinalStop", hostId, hostInstanceId });
  }
}

describe("WsRpcClient", () => {
  describe("released local unary probes", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const unavailable: HostTokenMintOutcome = {
      kind: "unavailable",
      detail: "authn offline",
    };

    it("probes again after not_provisioned, then uses the invited sign-in", async () => {
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [unavailable, unavailable, unavailable],
      });

      const first = await rig.start(undefined);
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      first.socket.fireMessage(
        doorFatal(
          "not_provisioned",
          "Host is not provisioned - enroll this computer",
          false,
        ),
      );
      await expect(first.pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostRpcError &&
          error.message.includes("No host-only token is held for this host"),
      );
      const second = await rig.start(undefined);
      expect(second.open.token).toBe(NO_HOST_TOKEN_PROBE);
      second.socket.fireMessage(
        doorFatal("owner_sign_in", "sign-in invited", false),
      );
      const invited = await socketAfter(rig.sockets, 2);
      const signIn = await openRecordedSocket(invited);
      expect(signIn.open.token).toBe(RELEASED_TEST_SIGN_IN);
      await completeReleasedStatusCall(invited, second.pending);
      expect(
        rig.sockets.map(({ sent }) => expectOpenFrame(sent[0] ?? "").token),
      ).toEqual([
        NO_HOST_TOKEN_PROBE,
        NO_HOST_TOKEN_PROBE,
        RELEASED_TEST_SIGN_IN,
      ]);
    });

    it.each(["not_provisioned", "owner_sign_in"] as const)(
      "probes again on the next call when the invited sign-in is refused %s",
      async (doorReason) => {
        const rig = makeReleasedUnaryRig({
          row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
          initialToken: null,
          outcomes: [unavailable, unavailable, unavailable],
        });

        const first = await rig.start(undefined);
        expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
        first.socket.fireMessage(
          doorFatal("owner_sign_in", "current computer invited sign-in", false),
        );
        const invited = await socketAfter(rig.sockets, 1);
        expect((await openRecordedSocket(invited)).open.token).toBe(
          RELEASED_TEST_SIGN_IN,
        );
        invited.socket.fireMessage(
          doorFatal(doorReason, "the invited sign-in was not taken", false),
        );
        await expect(first.pending).rejects.toBeInstanceOf(HostRpcError);

        const next = await rig.start(undefined);
        expect(next.open.token).toBe(NO_HOST_TOKEN_PROBE);
        next.socket.fireMessage(
          doorFatal("not_admitted", "not admitted", false),
        );
        await expect(next.pending).rejects.toBeInstanceOf(HostRpcError);
      },
    );

    it("uses the sign-in only after a current personal probe invites it", async () => {
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [unavailable, unavailable],
      });

      const first = await rig.start(undefined);
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      first.socket.fireMessage(
        doorFatal("owner_sign_in", "current computer invited sign-in", false),
      );
      const invited = await socketAfter(rig.sockets, 1);
      const open = await openRecordedSocket(invited);
      expect(open.open.token).toBe(RELEASED_TEST_SIGN_IN);
      await completeReleasedStatusCall(invited, first.pending);

      expect(
        rig.sockets.map(({ sent }) => expectOpenFrame(sent[0] ?? "").token),
      ).toEqual([NO_HOST_TOKEN_PROBE, RELEASED_TEST_SIGN_IN]);
      expect(rig.doorRefusals()).toBe(0);
      expect(
        rig.hosts.opensReleasedWay(RELEASED_TEST_USER, RELEASED_TEST_HOST),
      ).toBe(false);
    });

    it("does not send sign-in when owner_sign_in follows a not-admitted mint", async () => {
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [{ kind: "not-admitted" }],
      });

      const first = await rig.start(undefined);
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      first.socket.fireMessage(
        doorFatal(
          "owner_sign_in",
          "authn already answered not-admitted",
          false,
        ),
      );
      await expect(first.pending).rejects.toBeInstanceOf(HostRpcError);
      expect(
        rig.sockets.map(({ sent }) => expectOpenFrame(sent[0] ?? "").token),
      ).toEqual([NO_HOST_TOKEN_PROBE]);
    });

    it("redials with a probe after registering, then follows the settled invitation", async () => {
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [unavailable, unavailable],
      });

      const first = await rig.start(undefined);
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      const mintAttemptsBeforeRegistering = rig.mintAttempts();
      first.socket.fireMessage(
        doorFatal(
          "registering",
          "This computer does not know its owner yet",
          true,
        ),
      );
      const second = await socketAfter(rig.sockets, 1);
      expect((await openRecordedSocket(second)).open.token).toBe(
        NO_HOST_TOKEN_PROBE,
      );
      expect(rig.mintAttempts()).toBe(mintAttemptsBeforeRegistering);
      expect(rig.doorRefusals()).toBe(0);
      second.socket.fireMessage(
        doorFatal("owner_sign_in", "sign-in invited", false),
      );
      const invited = await socketAfter(rig.sockets, 2);
      expect((await openRecordedSocket(invited)).open.token).toBe(
        RELEASED_TEST_SIGN_IN,
      );
      await completeReleasedStatusCall(invited, first.pending);
      expect(rig.doorRefusals()).toBe(0);
      expect(
        rig.sockets.map(({ sent }) => expectOpenFrame(sent[0] ?? "").token),
      ).toEqual([
        NO_HOST_TOKEN_PROBE,
        NO_HOST_TOKEN_PROBE,
        RELEASED_TEST_SIGN_IN,
      ]);
    });

    it.each([
      ["on its own socket", []],
      ["on an adopted session", [UNARY_CAPABILITY_PERSISTENT_SESSION]],
    ])(
      "sends nothing %s for a write a Clear ended while the computer was registering",
      async (_path, capabilities) => {
        const rig = makeReleasedUnaryRig({
          row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
          initialToken: null,
          outcomes: [unavailable, unavailable],
        });
        let cleared = false;
        guardHostDispatch(rig.callerSignal, () => !cleared);

        const first = await rig.start(undefined);
        const outcome = first.pending.catch((error: unknown) => error);
        first.socket.fireMessage(
          doorFatal(
            "registering",
            "This computer does not know its owner yet",
            true,
          ),
        );
        const second = await socketAfter(rig.sockets, 1);
        await openRecordedSocket(second);
        second.socket.fireMessage(
          doorFatal("owner_sign_in", "sign-in invited", false),
        );
        const invited = await socketAfter(rig.sockets, 2);
        await openRecordedSocket(invited);
        const nextFrame = invited.socket.nextSend();
        cleared = true;
        invited.socket.fireMessage(
          openAckWithOptionalHostEchoAndCapabilities(
            { major: 1, minor: 0 },
            capabilities,
          ),
        );

        await Promise.race([outcome, nextFrame]);
        expect(invited.sent.map(({ kind }) => kind)).toEqual(["open"]);
        expect(await outcome).toBeInstanceOf(HostRequestAbortedError);
      },
    );

    it("returns the existing no-token error when registering lasts through a unary response deadline", async () => {
      vi.useFakeTimers();
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [unavailable],
      });

      const t0 = Date.now();
      const first = await rig.start(25);
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      const expectedNoToken = expect(first.pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostRpcError &&
          error.message.includes("No host-only token is held for this host") &&
          !error.message.includes("This computer does not know"),
      );
      let settled = false;
      const observed = first.pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      first.socket.fireMessage(
        doorFatal(
          "registering",
          "This computer does not know its owner yet",
          true,
        ),
      );
      await vi.advanceTimersByTimeAsync(Math.max(0, t0 + 24 - Date.now()));
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expectedNoToken;
      await observed;
      expect(rig.sockets).toHaveLength(1);
      expect(first.recorded.sent.map(({ kind }) => kind)).toEqual(["open"]);
      expect(rig.doorRefusals()).toBe(0);
      expect(
        rig.hosts
          .currentInstance(RELEASED_TEST_HOST)
          .registrationFor(RELEASED_TEST_USER)?.pending,
      ).toBe(true);
      expect(
        rig.hosts.probeDeclined(RELEASED_TEST_USER, RELEASED_TEST_HOST),
      ).toBe(false);
    });

    it("keeps the original deadline through a slow mint after registering settles", async () => {
      vi.useFakeTimers();
      let resolveSlowMint: (
        source: OpenFrameBearerSource | null,
      ) => void = () => {
        throw new Error("slow mint resolver was not initialized");
      };
      const slowMint = new Promise<OpenFrameBearerSource | null>((resolve) => {
        resolveSlowMint = resolve;
      });
      let markRunningMintEntered: () => void = () => {
        throw new Error("running mint entry was not initialized");
      };
      const runningMintEntered = new Promise<void>((resolve) => {
        markRunningMintEntered = resolve;
      });
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [unavailable],
        runningHostMintFor: () => {
          markRunningMintEntered();
          return slowMint;
        },
      });
      let settled = false;

      try {
        const t0 = Date.now();
        const first = await rig.start(500);
        expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
        const observedError = first.pending.then(
          () => {
            settled = true;
            return null;
          },
          (error: unknown) => {
            settled = true;
            return error;
          },
        );

        first.socket.fireMessage(
          doorFatal(
            "registering",
            "This computer does not know its owner yet",
            true,
          ),
        );
        const second = await socketAfter(rig.sockets, 1);
        expect((await openRecordedSocket(second)).open.token).toBe(
          NO_HOST_TOKEN_PROBE,
        );
        await vi.advanceTimersByTimeAsync(Math.max(0, t0 + 499 - Date.now()));
        expect(Date.now()).toBeLessThan(t0 + 500);
        second.socket.fireMessage(
          doorFatal("owner_sign_in", "sign-in invited", false),
        );
        await runningMintEntered;
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(Math.max(0, t0 + 500 - Date.now()));
        expect(settled).toBe(true);
        const error = await observedError;
        expect(error).toBeInstanceOf(HostRpcError);
        if (!(error instanceof HostRpcError))
          throw new Error("the unary deadline did not return a host RPC error");
        expect(error.message).toContain(
          "No host-only token is held for this host",
        );
        expect(error.message).not.toContain("This computer does not know");
        expect(rig.sockets).toHaveLength(2);
        expect(second.sent.map(({ kind }) => kind)).toEqual(["open"]);
        expect(rig.doorRefusals()).toBe(0);
      } finally {
        if (!settled) resolveSlowMint(null);
        vi.useRealTimers();
      }
    });

    it("returns the ambiguous response timeout when registering settles and the request was sent", async () => {
      vi.useFakeTimers();
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [unavailable],
      });
      let settled = false;

      const t0 = Date.now();
      const first = await rig.start(500);
      const observedError = first.pending.then(
        () => {
          settled = true;
          return null;
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      first.socket.fireMessage(
        doorFatal(
          "registering",
          "This computer does not know its owner yet",
          true,
        ),
      );

      const second = await socketAfter(rig.sockets, 1);
      expect((await openRecordedSocket(second)).open.token).toBe(
        NO_HOST_TOKEN_PROBE,
      );
      await vi.advanceTimersByTimeAsync(Math.max(0, t0 + 350 - Date.now()));
      expect(Date.now()).toBeLessThan(t0 + 500);
      second.socket.fireMessage(
        doorFatal("owner_sign_in", "sign-in invited", false),
      );

      const invited = await socketAfter(rig.sockets, 2);
      expect((await openRecordedSocket(invited)).open.token).toBe(
        RELEASED_TEST_SIGN_IN,
      );
      const requestSent = invited.socket.nextSend();
      invited.socket.fireMessage(
        openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
      );
      await requestSent;
      expect(invited.sent.map(({ kind }) => kind)).toEqual(["open", "request"]);
      expect(Date.now()).toBeLessThan(t0 + 500);

      await vi.advanceTimersByTimeAsync(Math.max(0, t0 + 499 - Date.now()));
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      const error = await observedError;
      expect(error).toBeInstanceOf(HostTransportFailureError);
      expect(error).not.toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(error)).toBe(true);
      if (!(error instanceof HostTransportFailureError))
        throw new Error(
          "the dispatched unary did not return a transport failure",
        );
      expect(error.message).toContain("frame timed out");
      expect(error.message).not.toContain(
        "No host-only token is held for this host",
      );
      expect(error.message).not.toContain("This computer does not know");
      expect(rig.sockets).toHaveLength(3);
      expect(invited.sent.map(({ kind }) => kind)).toEqual(["open", "request"]);
    });

    it.each([
      { name: "success response", answer: "response" },
      { name: "no-dispatch attestation", answer: "attestation" },
      { name: "caller abort", answer: "caller-abort" },
    ] as const)(
      "keeps the one-shot request alive after registering deadline for $name",
      async ({ answer }) => {
        vi.useFakeTimers();
        const responseTimeoutMs = 1_000;
        const attestationWindowMs = 500;
        const t0 = Date.now();
        const rig = makeReleasedUnaryRig({
          row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
          initialToken: null,
          outcomes: [unavailable],
          hostAttestationWindowMs: attestationWindowMs,
        });
        try {
          const first = await rig.start(responseTimeoutMs);
          const outcome = first.pending.then(
            (result) => ({ kind: "resolved" as const, result }),
            (error: unknown) => ({ kind: "rejected" as const, error }),
          );
          expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
          first.socket.fireMessage(
            doorFatal(
              "registering",
              "This computer does not know its owner yet",
              true,
            ),
          );

          const retryProbe = await socketAfter(rig.sockets, 1);
          expect((await openRecordedSocket(retryProbe)).open.token).toBe(
            NO_HOST_TOKEN_PROBE,
          );
          retryProbe.socket.fireMessage(
            doorFatal("owner_sign_in", "sign-in invited", false),
          );

          const invited = await socketAfter(rig.sockets, 2);
          expect((await openRecordedSocket(invited)).open.token).toBe(
            RELEASED_TEST_SIGN_IN,
          );
          const requestSent = invited.socket.nextSend();
          invited.socket.fireMessage(
            openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
          );
          await requestSent;
          expect(invited.sent.map(({ kind }) => kind)).toEqual([
            "open",
            "request",
          ]);
          expect(Date.now()).toBeLessThan(t0 + responseTimeoutMs);

          await vi.advanceTimersByTimeAsync(
            Math.max(0, t0 + responseTimeoutMs - 1 - Date.now()),
          );
          expect(Date.now()).toBeLessThan(t0 + responseTimeoutMs);
          await vi.advanceTimersByTimeAsync(1);
          expect(Date.now()).toBe(t0 + responseTimeoutMs);
          expect(invited.socket.closed).toBeNull();

          if (answer === "caller-abort") {
            rig.abortCaller();
            const result = await outcome;
            expect(result.kind).toBe("rejected");
            if (result.kind !== "rejected") {
              throw new Error("caller abort unexpectedly resolved the request");
            }
            expect(result.error).toBeInstanceOf(HostRequestAbortedError);
            if (!(result.error instanceof HostRequestAbortedError)) {
              throw new Error("caller abort did not preserve its abort error");
            }
            expect(result.error.mayHaveDispatched).toBe(true);
            expect(invited.socket.closed).toEqual({
              code: 1000,
              reason: "authority-aborted",
            });
            expect(vi.getTimerCount()).toBe(0);
            return;
          }

          const requestFrame = expectRequestFrame(invited.sent[1] ?? "");
          if (answer === "response") {
            invited.socket.fireMessage({
              kind: "response",
              requestId: requestFrame.requestId,
              method: requestFrame.method,
              schemaVersion: requestFrame.schemaVersion,
              result: { ready: true },
              error: null,
            });
            await expect(outcome).resolves.toEqual({
              kind: "resolved",
              result: { ready: true },
            });
          } else {
            invited.socket.fireMessage({
              kind: "fatalError",
              details: {
                code: "RPC_REQUEST_TIMEOUT",
                reason:
                  "Timed out waiting for 'request' frame after openAck (30000ms)",
                incompatibleMethods: null,
                upgradeGuidance: null,
                retryable: true,
              },
            });
            const result = await outcome;
            expect(result.kind).toBe("rejected");
            if (result.kind !== "rejected") {
              throw new Error("no-dispatch attestation unexpectedly resolved");
            }
            expect(result.error).toBeInstanceOf(RetryableTransportError);
            expect(mayHaveReachedHost(result.error)).toBe(false);
          }
          expect(rig.sockets).toHaveLength(3);
        } finally {
          rig.abortCaller();
          vi.useRealTimers();
        }
      },
    );

    it("returns the existing no-token error when registering arrives after the unary deadline", async () => {
      vi.useFakeTimers();
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [unavailable],
      });

      const t0 = Date.now();
      const first = await rig.start(25);
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      const expectedNoToken = expect(first.pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostRpcError &&
          error.message.includes("No host-only token is held for this host") &&
          !error.message.includes("This computer does not know"),
      );
      let settled = false;
      const observed = first.pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      await vi.advanceTimersByTimeAsync(Math.max(0, t0 + 26 - Date.now()));
      expect(settled).toBe(false);
      first.socket.fireMessage(
        doorFatal(
          "registering",
          "This computer does not know its owner yet",
          true,
        ),
      );
      await expectedNoToken;
      await observed;
      expect(rig.sockets).toHaveLength(1);
      expect(first.recorded.sent.map(({ kind }) => kind)).toEqual(["open"]);
      expect(rig.doorRefusals()).toBe(0);
      expect(
        rig.hosts
          .currentInstance(RELEASED_TEST_HOST)
          .registrationFor(RELEASED_TEST_USER)?.pending,
      ).toBe(true);
      expect(
        rig.hosts.probeDeclined(RELEASED_TEST_USER, RELEASED_TEST_HOST),
      ).toBe(false);
    });

    it("uses the host-only token on the call after invited sign-in admission", async () => {
      const freshToken = "unary-host-token-after-invited-sign-in";
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [
          unavailable,
          {
            kind: "ok",
            token: { token: freshToken, expiresAtMs: Date.now() + 60_000 },
          },
        ],
      });

      const invitedCall = await rig.start(undefined);
      expect(invitedCall.open.token).toBe(NO_HOST_TOKEN_PROBE);
      invitedCall.socket.fireMessage(
        doorFatal("owner_sign_in", "current computer invited sign-in", false),
      );
      const invited = await socketAfter(rig.sockets, 1);
      expect((await openRecordedSocket(invited)).open.token).toBe(
        RELEASED_TEST_SIGN_IN,
      );
      await completeReleasedStatusCall(invited, invitedCall.pending);

      const nextCall = await rig.start(undefined);
      expect(nextCall.open.token).toBe(freshToken);
      await completeReleasedStatusCall(nextCall.recorded, nextCall.pending);
      expect(
        rig.sockets.map(({ sent }) => expectOpenFrame(sent[0] ?? "").token),
      ).toEqual([NO_HOST_TOKEN_PROBE, RELEASED_TEST_SIGN_IN, freshToken]);
      expect(rig.doorRefusals()).toBe(0);
      expect(
        rig.hosts.opensReleasedWay(RELEASED_TEST_USER, RELEASED_TEST_HOST),
      ).toBe(false);
    });

    it("retries an expired held token through a probe and invitation in one call", async () => {
      const expired = {
        token: "unary-held-token-refused-as-expired",
        expiresAtMs: Date.now() - 1,
      };
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: expired,
        outcomes: [unavailable, unavailable, unavailable],
      });

      const attempt = await rig.start(undefined);
      expect(attempt.open.token).toBe(expired.token);
      attempt.socket.fireMessage(
        doorFatal("token_expired", "held host-only token expired", false),
      );
      const probe = await socketAfter(rig.sockets, 1);
      expect((await openRecordedSocket(probe)).open.token).toBe(
        NO_HOST_TOKEN_PROBE,
      );
      probe.socket.fireMessage(
        doorFatal("owner_sign_in", "current computer invited sign-in", false),
      );
      const invited = await socketAfter(rig.sockets, 2);
      expect((await openRecordedSocket(invited)).open.token).toBe(
        RELEASED_TEST_SIGN_IN,
      );
      await completeReleasedStatusCall(invited, attempt.pending);

      expect(
        rig.sockets.map(({ sent }) => expectOpenFrame(sent[0] ?? "").token),
      ).toEqual([expired.token, NO_HOST_TOKEN_PROBE, RELEASED_TEST_SIGN_IN]);
      expect(rig.doorRefusals()).toBe(0);
    });

    it("probes again after an admitted host token clears a declined probe", async () => {
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "user", id: RELEASED_TEST_USER } },
        initialToken: null,
        outcomes: [
          unavailable,
          {
            kind: "ok",
            token: {
              token: "unary-admitted-host-token",
              expiresAtMs: Date.now() + 60_000,
            },
          },
          unavailable,
        ],
      });

      const first = await rig.start(undefined);
      expect(first.open.token).toBe(NO_HOST_TOKEN_PROBE);
      first.socket.fireMessage(
        doorFatal("not_admitted", "not admitted", false),
      );
      await expect(first.pending).rejects.toBeInstanceOf(HostRpcError);
      const admitted = await rig.start(undefined);
      expect(admitted.open.token).toBe("unary-admitted-host-token");
      await completeReleasedStatusCall(admitted.recorded, admitted.pending);

      rig.setCurrent(null);
      const laterOutage = await rig.start(undefined);
      expect(laterOutage.open.token).toBe(NO_HOST_TOKEN_PROBE);
      laterOutage.socket.fireMessage(
        doorFatal(
          "not_admitted",
          "not admitted during the later outage",
          false,
        ),
      );
      await expect(laterOutage.pending).rejects.toBeInstanceOf(HostRpcError);
    });

    it("keeps a token minted before the held-token refusal is handled", async () => {
      const rig = makeReleasedUnaryRig({
        row: { owner: { kind: "team", id: "team-1", name: "Team" } },
        initialToken: {
          token: "held-expired-before-mint",
          expiresAtMs: Date.now() - 1,
        },
        outcomes: [
          unavailable,
          {
            kind: "ok",
            token: {
              token: "minted-before-refusal-handled",
              expiresAtMs: Date.now() + 60_000,
            },
          },
          unavailable,
        ],
      });

      const first = await rig.start(undefined);
      expect(first.open.token).toBe("held-expired-before-mint");
      const minted = await rig.tokens.obtain(
        RELEASED_TEST_USER,
        RELEASED_TEST_HOST,
        false,
        { signal: null, owner: null },
      );
      expect(minted.kind).toBe("ok");

      first.socket.fireMessage(
        doorFatal("token_expired", "expired held token", false),
      );
      await expect(first.pending).rejects.toBeInstanceOf(HostRpcError);

      rig.setCurrent({
        token: "minted-before-refusal-handled",
        expiresAtMs: Date.now() - 1,
      });

      const afterExpiry = await rig.start(undefined);
      expect(afterExpiry.open.token).toBe("minted-before-refusal-handled");
      await completeReleasedStatusCall(
        afterExpiry.recorded,
        afterExpiry.pending,
      );
      expect(
        rig.sockets.map(({ sent }) => expectOpenFrame(sent[0] ?? "").token),
      ).toEqual(["held-expired-before-mint", "minted-before-refusal-handled"]);
    });
  });

  it("puts the configured client identity on every open frame", async () => {
    // EVERY open frame, not just the first: this transport dials a fresh
    // socket per RPC, so an identity resolved anywhere other than
    // construction would be sent inconsistently across a session's calls -
    // and against a floored host, inconsistently ADMITTED.
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-identity",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    for (let call = 0; call < 2; call += 1) {
      const pending = client.request("host.echo", { message: "hi" });
      await flush();
      const stub = sockets[call].socket;
      stub.fireOpen();
      await flush();
      expect(expectOpenFrame(sockets[call].sent[0]).clientIdentity).toEqual({
        kind: TEST_CLIENT_IDENTITY.kind,
        compatibilityEpoch: TEST_CLIENT_IDENTITY.compatibilityEpoch,
        appVersion: TEST_CLIENT_IDENTITY.appVersion,
      });
      stub.fireMessage(openAckWithOptionalHostEcho({ major: 1, minor: 0 }));
      await flush();
      stub.fireMessage({
        kind: "response",
        requestId: "req-identity",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        result: { echoed: "HI" },
        error: null,
      });
      await expect(pending).resolves.toEqual({ echoed: "HI" });
    }
    expect(sockets).toHaveLength(2);
  });

  it.each(TAGGED_HOST_ADMISSION_FIXTURES)(
    "loopback epoch-3 OPEN is admitted by $line only when its host-token audience matches",
    async (hostLine) => {
      const { factory, sockets, nextSocket } = makeFactory();
      const identity = {
        kind: "desktop" as const,
        compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
        appVersion: "2.0.0",
      };
      const raw = new WsRpcClient<typeof testRegistry>({
        clientIdentity: identity,
        registry: testRegistry,
        requestId: () => "req-loopback-tagged-host",
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const client = new BoundWsRpcClient(
        raw,
        authorityForToken("fake-host-token"),
      );
      const socketCreated = nextSocket();
      const pending = client.request("host.echo", { message: "hi" });
      await socketCreated;
      const recorded = sockets[0];
      if (recorded === undefined) {
        throw new Error("the loopback OPEN did not create a websocket");
      }
      const openSent = recorded.socket.nextSend();
      recorded.socket.fireOpen();
      await openSent;
      const openFrame = expectOpenFrame(recorded.sent[0]);
      expect(openFrame.clientIdentity).toEqual(identity);
      expect(openFrame.token).toBe("fake-host-token");

      const decision = admitTaggedLoopbackOpen(
        hostLine,
        openFrame.clientIdentity,
        openFrame.token,
        "host",
      );
      if (decision.kind === "fatal") {
        recorded.socket.fireMessage({
          kind: "fatalError",
          details: decision.details,
        });
        recorded.socket.fireClose(4401, "unauthorized", true);
        await expect(pending).rejects.toSatisfy((error: unknown) => {
          return (
            error instanceof HostRpcError &&
            error.code === decision.details.code &&
            error.fatalDetails?.code === decision.details.code
          );
        });
        expect(recorded.sent).toHaveLength(1);
        return;
      }

      const requestSent = recorded.socket.nextSend();
      recorded.socket.fireMessage(
        openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
      );
      await requestSent;
      const request = expectRequestFrame(recorded.sent[1]);
      recorded.socket.fireMessage({
        kind: "response",
        requestId: request.requestId,
        method: request.method,
        schemaVersion: request.schemaVersion,
        result: { echoed: "HI" },
        error: null,
      });
      await expect(pending).resolves.toEqual({ echoed: "HI" });
      expect(recorded.sent).toHaveLength(2);
    },
  );

  it.each([true, false] as const)(
    "current packaged floor 3 refuses epoch-2 desktop loopback OPEN with pool=$poolConfigured",
    async (poolConfigured) => {
      const { factory, sockets, nextSocket } = makeFactory();
      const currentHost = CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE;
      const raw = new WsRpcClient<typeof testRegistry>({
        clientIdentity: {
          kind: "desktop",
          compatibilityEpoch: 2,
          appVersion: "1.5.4",
        },
        registry: testRegistry,
        requestId: () => "req-loopback-epoch-2",
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const client = new BoundWsRpcClient(
        raw,
        authorityForToken("fake-host-token"),
      );
      const socketCreated = nextSocket();
      const pending = client.request("host.echo", { message: "hi" });
      await socketCreated;
      const recorded = sockets[0];
      if (recorded === undefined) {
        throw new Error("the loopback OPEN did not create a websocket");
      }
      const openSent = recorded.socket.nextSend();
      recorded.socket.fireOpen();
      await openSent;
      const openFrame = expectOpenFrame(recorded.sent[0]);
      expect(openFrame.token).toBe("fake-host-token");
      expect(openFrame.clientIdentity).toMatchObject({
        kind: "desktop",
        compatibilityEpoch: 2,
      });

      const decision = admitTaggedLoopbackOpen(
        currentHost,
        openFrame.clientIdentity,
        openFrame.token,
        "host",
      );
      expect(decision.kind).toBe("fatal");
      if (decision.kind !== "fatal") {
        throw new Error("the epoch-2 loopback identity was accepted");
      }
      expect(decision.details.clientCompatibilityRequirement).toMatchObject({
        minimumCompatibilityEpoch: 3,
        observedCompatibilityEpoch: 2,
        failure: "below-minimum",
        observedClientKind: "desktop",
      });
      recorded.socket.fireMessage({
        kind: "fatalError",
        details: decision.details,
      });
      recorded.socket.fireClose(4001, "incompatible", true);
      await expect(pending).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof HostRpcError &&
          error.code === "INCOMPATIBLE" &&
          error.fatalDetails?.clientCompatibilityRequirement
            ?.minimumCompatibilityEpoch === 3
        );
      });
      expect(recorded.sent).toHaveLength(1);

      const pool = poolConfigured ? poolEntry : null;
      const serving: HostServingDecision = {
        servingPeer: poolConfigured ? poolEntry : null,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      };
      const route = HOST_UNARY_RPC_ROUTES["epic.listTasks"];
      const dispatch = decideHostRpcDispatch(
        "epic.listTasks",
        route,
        mockLocalHostEntry,
        null,
        createHostRpcTierPlan(pool),
        null,
        serving,
        null,
      );
      expect(dispatch).toMatchObject({
        kind: "dispatch",
        entry: {
          hostId: poolConfigured ? poolEntry.hostId : mockLocalHostEntry.hostId,
        },
      });
    },
  );

  it("omits only a null appVersion, never the identity or the epoch", async () => {
    const { factory, sockets } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: { kind: "cli", compatibilityEpoch: 3, appVersion: null },
      registry: testRegistry,
      requestId: () => "req-no-version",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const pending = client.request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: null,
        authority: authorityForToken("token-abc"),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    expect(expectOpenFrame(sockets[0].sent[0]).clientIdentity).toEqual({
      kind: "cli",
      compatibilityEpoch: 3,
    });
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "req-no-version",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "HI" },
      error: null,
    });
    await expect(pending).resolves.toEqual({ echoed: "HI" });
  });

  it("walks dial → open → openAck → request → response → close on the happy path", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-1",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "hi" });
    await flush();

    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe(mockLocalHostEntry.websocketUrl);

    const stub = sockets[0].socket;
    stub.fireOpen();
    await flush();

    expect(sockets[0].sent).toHaveLength(1);
    const openFrame = expectOpenFrame(sockets[0].sent[0]);
    expect(openFrame.token).toBe("token-abc");
    expect(openFrame.manifest).toEqual({
      "host.status": { major: 1, minor: 0 },
    });
    expect(openFrame.optionalManifest).toEqual({
      "host.echo": { major: 1, minor: 0 },
    });

    stub.fireMessage(openAckWithOptionalHostEcho({ major: 1, minor: 0 }));
    await flush();

    expect(sockets[0].sent).toHaveLength(2);
    const requestFrame = expectRequestFrame(sockets[0].sent[1]);
    expect(requestFrame).toEqual({
      kind: "request",
      requestId: "req-1",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      params: { message: "hi" },
      idempotencyKey: null,
    });
    expect(stub.closed).toBeNull();

    stub.fireMessage({
      kind: "response",
      requestId: "req-1",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "HI" },
      error: null,
    });

    await expect(pending).resolves.toEqual({ echoed: "HI" });
    expect(stub.closed).toEqual({ code: 1000, reason: "ok" });
  });

  // G4: a recovery sweep no longer re-issues a read whose attempt is still in
  // flight, which is safe only if an attempt cannot outlive its socket. A host
  // restart closes the socket under a dispatched request; the request has to
  // fail at the close, where the query layer and the next sweep can see it,
  // not sit out a frame budget sized for a live host.
  it("rejects a request in flight the moment its socket closes, not at its frame timeout", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-drop",
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 60_000,
      hostAttestationWindowMs: undefined,
    });

    const settled = client.request("host.echo", { message: "hi" }).then(
      () => null,
      (reason: unknown) => reason,
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    expect(expectRequestFrame(sockets[0].sent[1]).requestId).toBe("req-drop");

    const closedAt = Date.now();
    sockets[0].socket.fireClose(1006, "host restarted", false);
    const error = await settled;

    // Unkeyed, so the outcome is ambiguous and the class says so. What this
    // pins is WHEN the failure arrives: at the close, with a minute of frame
    // budget still left.
    expect(error).toBeInstanceOf(HostTransportFailureError);
    expect(error).not.toBeInstanceOf(RetryableTransportError);
    expect(error instanceof Error ? error.message : "").toContain(
      "WebSocket closed before next frame",
    );
    expect(Date.now() - closedAt).toBeLessThan(1_000);
    expect(sockets).toHaveLength(1);
  });

  describe("cloud verdict wire (lane 5, F1 unary carrier + F2 queued unary)", () => {
    function authorityWithVerdict(
      token: string,
      verdictRef: { value: boolean },
    ): HostRequestAuthority {
      return {
        ...authorityForToken(token),
        cloudAuthorized: () => verdictRef.value,
      };
    }

    /**
     * `host-messenger.ts`'s `cloudAuthorized` doc comment requires a LIVE read
     * at send time, not a value captured when the request was issued -
     * `WsRpcClient` reads it inline at `session.send({kind:"open", ...})`,
     * which is after `await session.dial()`. This request sits "queued"
     * behind its own dial (the stub socket has not fired `open` yet, so
     * nothing has gone out) while the authority is demoted - the same window
     * F2 names. If the read were hoisted above the dial (captured into a local
     * before `session.dial()`), the open frame would carry the pre-demotion
     * `true` instead.
     */
    it("the open frame carries the verdict as it stands at dial completion, not as it stood when the request was issued", async () => {
      const { factory, sockets } = makeFactory();
      const inner = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => "req-verdict-1",
        webSocketFactory: factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const verdict = { value: true };
      const authority = authorityWithVerdict("token-abc", verdict);

      const pending = inner.request(
        "host.status",
        {},
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await flush();

      expect(sockets).toHaveLength(1);
      // Queued behind its own dial: the stub has not fired `open`, so no
      // frame has gone out yet. Demote here, while the request waits.
      expect(sockets[0].sent).toHaveLength(0);
      verdict.value = false;

      sockets[0].socket.fireOpen();
      await flush();

      const openFrame = expectOpenFrame(sockets[0].sent[0]);
      expect(openFrame.cloudAuthorized).toBe(false);

      sockets[0].socket.fireMessage({
        kind: "openAck",
        manifest: { "host.status": { major: 1, minor: 0 } },
      });
      await flush();
      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: "req-verdict-1",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        result: { ready: true },
        error: null,
      });
      await expect(pending).resolves.toEqual({ ready: true });
    });

    it("positive control: an authority with no demotion in the queued window sends the value it started with, unchanged", async () => {
      const { factory, sockets } = makeFactory();
      const inner = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => "req-verdict-2",
        webSocketFactory: factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const verdict = { value: true };
      const authority = authorityWithVerdict("token-abc", verdict);

      void inner.request(
        "host.status",
        {},
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await flush();
      sockets[0].socket.fireOpen();
      await flush();

      const openFrame = expectOpenFrame(sockets[0].sent[0]);
      expect(openFrame.cloudAuthorized).toBe(true);
    });

    it("an authority built with no `cloudAuthorized` source omits the key rather than sending a default", async () => {
      const { factory, sockets } = makeFactory();
      const inner = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => "req-verdict-3",
        webSocketFactory: factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const authority = authorityForToken("token-abc");

      void inner.request(
        "host.status",
        {},
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await flush();
      sockets[0].socket.fireOpen();
      await flush();

      const openFrame = expectOpenFrame(sockets[0].sent[0]);
      expect(openFrame).not.toHaveProperty("cloudAuthorized");
    });
  });

  /**
   * A caller's version floor has to be answered by the handshake of the
   * connection that carries its request, because that is the only connection
   * whose version is a fact about what will actually serve the call. Every
   * local unary dials and handshakes afresh, so a floor established anywhere
   * earlier - a render-time registry read, or even a probe RPC that forces its
   * own handshake - describes a host process that can be gone by the time this
   * frame is written.
   *
   * These pin the refusal at the only place that closes it, and that it is
   * PRE-SEND: the frame count separates "refused" from "sent and rejected",
   * which for a create is the difference between nothing happening and an epic
   * existing on the wrong resolver.
   */
  it("refuses pre-send when the dispatch's own handshake is below the caller's floor", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-floor",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const settled = client
      .requestRequiringHostMethodVersion(
        "host.echo",
        { message: "hi" },
        { method: "host.echo", version: { major: 1, minor: 6 } },
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    // The open frame went out - the refusal is decided AFTER the handshake,
    // from what this host advertised, not from a guess made before dialing.
    expect(sockets[0].sent).toHaveLength(1);

    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 5 }),
    );
    await flush();

    const error = await settled;
    expect(error).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
    expect((error as HostMethodVersionUnsatisfiedError).negotiated).toEqual({
      major: 1,
      minor: 5,
    });
    // Never retried: the class extends `HostRpcError`, and a redial reaches
    // the same downgraded host.
    expect(error).toBeInstanceOf(HostRpcError);
    expect(error).not.toBeInstanceOf(RetryableTransportError);
    // The whole point: no request frame was ever written.
    expect(sockets[0].sent).toHaveLength(1);
  });

  it("refuses when the host does not advertise the required method at all", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-floor-absent",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    // The floor names a method this host's manifest has no entry for, which is
    // a different fact from "advertised, but too old" and must not read as
    // satisfied by the absence of a contradiction.
    const settled = client
      .requestRequiringHostMethodVersion(
        "host.echo",
        { message: "hi" },
        { method: "host.absent", version: { major: 1, minor: 1 } },
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 9 }),
    );
    await flush();

    const error = await settled;
    expect(error).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
    expect((error as HostMethodVersionUnsatisfiedError).negotiated).toBeNull();
    expect(sockets[0].sent).toHaveLength(1);
  });

  it("dispatches normally when the same handshake MEETS the floor", async () => {
    // The control. Without it every assertion above is also satisfied by a
    // floor that refuses unconditionally, which would break every caller.
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-floor-met",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.requestRequiringHostMethodVersion(
      "host.echo",
      { message: "hi" },
      { method: "host.echo", version: { major: 1, minor: 6 } },
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 6 }),
    );
    await flush();

    expect(sockets[0].sent).toHaveLength(2);
    expect(expectRequestFrame(sockets[0].sent[1]).method).toBe("host.echo");
    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "req-floor-met",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 6 },
      result: { echoed: "HI" },
      error: null,
    });
    await expect(pending).resolves.toEqual({ echoed: "HI" });
  });

  it("refuses across a MAJOR even when the minor is higher - a major is a break, not an upgrade", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-floor-major",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const settled = client
      .requestRequiringHostMethodVersion(
        "host.echo",
        { message: "hi" },
        { method: "host.echo", version: { major: 1, minor: 6 } },
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 2, minor: 9 }),
    );
    await flush();

    expect(await settled).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
    expect(sockets[0].sent).toHaveLength(1);
  });

  it("dials the priority `dialPriorityForMethod` computes for the method, not a literal - background for a listed method, interactive for an unlisted one", async () => {
    const { factory, sockets, nextSocket } = makeFactory();
    let nextRequestId = 0;
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => `req-priority-${(nextRequestId += 1)}`,
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const authority = authorityForToken("token-abc");

    // "host.status" is on `dial-priority.ts`'s background list. The first
    // call to an unclassified host owns the dial; a second call waits until
    // that handshake says whether the host keeps a session.
    const backgroundSocket = nextSocket();
    const backgroundPending = client.request(
      "host.status",
      {},
      {
        idempotencyKey: null,
        authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await backgroundSocket;
    expect(sockets).toHaveLength(1);
    expect(sockets[0].priority).toBe("background");

    // "host.echo" is not on the background list - it must fall through to
    // the interactive default. It stays queued until the ack below.
    // `claim` returns before `request` awaits, so a dial of its own would
    // already have called `create`.
    const interactivePending = client.request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: null,
        authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    expect(sockets).toHaveLength(1);

    const backgroundOpen = sockets[0].socket.nextSend();
    sockets[0].socket.fireOpen();
    await backgroundOpen;
    // This ack does not advertise a persistent session, so the waiter dials
    // its own socket and keeps the method's priority.
    const waiterSocket = nextSocket();
    const statusSent = sockets[0].socket.nextSend();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await waiterSocket;
    await statusSent;

    expect(sockets).toHaveLength(2);
    expect(sockets[1].priority).toBe("interactive");

    const statusRequest = expectRequestFrame(sockets[0].sent[1]);
    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: statusRequest.requestId,
      method: statusRequest.method,
      schemaVersion: statusRequest.schemaVersion,
      result: { ready: true },
      error: null,
    });
    await expect(backgroundPending).resolves.toEqual({ ready: true });

    const echoOpen = sockets[1].socket.nextSend();
    sockets[1].socket.fireOpen();
    await echoOpen;
    const echoSent = sockets[1].socket.nextSend();
    sockets[1].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await echoSent;
    const echoRequest = expectRequestFrame(sockets[1].sent[1]);
    sockets[1].socket.fireMessage({
      kind: "response",
      requestId: echoRequest.requestId,
      method: echoRequest.method,
      schemaVersion: echoRequest.schemaVersion,
      result: { echoed: "HI" },
      error: null,
    });
    await expect(interactivePending).resolves.toEqual({ echoed: "HI" });
  });

  it("strips a requested idempotency key on a legacy openAck and classifies post-send loss as unknown", async () => {
    const { factory, sockets } = makeFactory();
    const raw = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-legacy-key",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const pending = raw.request(
      "host.echo",
      { message: "hi" },
      {
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: "requested-key",
        authority: authorityForToken("token-abc"),
      },
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEchoAndCapabilities({ major: 1, minor: 0 }, [
        "future.capability",
      ]),
    );
    await flush();

    expect(expectRequestFrame(sockets[0].sent[1]).idempotencyKey).toBeNull();
    sockets[0].socket.fireError("connection dropped after dispatch");

    await expect(pending).rejects.toBeInstanceOf(HostTransportFailureError);
    await expect(pending).rejects.not.toBeInstanceOf(RetryableTransportError);
  });

  it("sends a requested key only after unary idempotency negotiation and keeps post-send loss retryable", async () => {
    const { factory, sockets } = makeFactory();
    const raw = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-keyed",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const pending = raw.request(
      "host.echo",
      { message: "hi" },
      {
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: "requested-key",
        authority: authorityForToken("token-abc"),
      },
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEchoAndCapabilities({ major: 1, minor: 0 }, [
        UNARY_CAPABILITY_IDEMPOTENCY_KEY,
      ]),
    );
    await flush();

    expect(expectRequestFrame(sockets[0].sent[1]).idempotencyKey).toBe(
      "requested-key",
    );
    sockets[0].socket.fireError("connection dropped after dispatch");

    await expect(pending).rejects.toBeInstanceOf(RetryableTransportError);
    // The CLASS on its own does not say why the retry is safe, and the two
    // grounds are not interchangeable: this one is safe only while the host
    // keeps deduplicating the key, which is what `createRetryingMessenger`
    // reads to require a key on the next attempt.
    await expect(pending).rejects.toMatchObject({ replaySafetyFromKey: true });
  });

  it("refuses to dispatch a replay the negotiated connection cannot key", async () => {
    const { factory, sockets, nextSocket } = makeFactory();
    const raw = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-unkeyable-replay",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const created = nextSocket();
    const pending = raw.request(
      "host.echo",
      { message: "hi" },
      {
        // What `createRetryingMessenger` sets after a post-send loss that only
        // a negotiated key made retryable.
        replayMustBeKeyed: true,
        requiredHostMethodVersion: null,
        idempotencyKey: "requested-key",
        authority: authorityForToken("token-abc"),
      },
    );
    // Attached before the openAck. The refusal lands while that frame is
    // consumed, before an `expect(...).rejects` could attach, and an
    // unhandled rejection fails the file while the assertions still pass.
    const outcome = pending.then(
      () => null,
      (reason: unknown) => reason,
    );
    await created;
    const opened = sockets[0].socket.nextSend();
    sockets[0].socket.fireOpen();
    await opened;
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEchoAndCapabilities({ major: 1, minor: 0 }, [
        // The re-dial landed on an incarnation without unary idempotency. The
        // sibling test above proves this same openAck strips the key and sends
        // anyway on a FIRST attempt, which is correct there and a second
        // undeduplicated execution here.
        "future.capability",
      ]),
    );

    // `sent[0]` is the open frame. Nothing followed it: the refusal is the
    // point, so a rejection alone would not distinguish this from dispatching
    // and then failing.
    const error: unknown = await outcome;
    expect(sockets[0].sent).toHaveLength(1);
    expect(error).toBeInstanceOf(HostTransportFailureError);
    // Deliberately NOT retryable: the first attempt may already have
    // committed, so the honest answer is ambiguity, not a third attempt.
    // This attempt itself sent nothing, so it does not read as reached.
    expect(error).not.toBeInstanceOf(RetryableTransportError);
    expect(mayHaveReachedHost(error)).toBe(false);
    if (!(error instanceof HostTransportFailureError)) {
      throw new Error("expected the unkeyed replay refusal");
    }
    expect(error.fatalDetails).not.toBeNull();
  });

  it("aborting the captured authority closes and settles the in-flight socket", async () => {
    const { factory, sockets } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-abort",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const lifetime = new AbortController();
    const pending = client.request(
      "host.echo",
      { message: "hi" },
      {
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
        authority: {
          endpoint: {
            hostId: mockLocalHostEntry.hostId,
            websocketUrl: mockLocalHostEntry.websocketUrl,
          },
          bearer: new MutableBearerLease("token-abc", "test-user"),
          abortSignal: lifetime.signal,
        },
      },
    );
    await flush();
    expect(sockets).toHaveLength(1);

    lifetime.abort("host-replaced");

    await expect(pending).rejects.toBeInstanceOf(HostRequestAbortedError);
    expect(sockets[0].socket.closed).toEqual({
      code: 1000,
      reason: "authority-aborted",
    });
  });

  // An abort stops the caller waiting; it does not recall a frame already on
  // the wire. The two aborts differ only in whether the request was sent
  // (traycerai/traycer#2546, round 10, finding 4).
  it("an abort after the request frame was sent says the request may have reached the host", async () => {
    const { factory, sockets } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-abort-after-send",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const lifetime = new AbortController();
    const outcome = client
      .request(
        "host.echo",
        { message: "hi" },
        {
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
          authority: {
            endpoint: {
              hostId: mockLocalHostEntry.hostId,
              websocketUrl: mockLocalHostEntry.websocketUrl,
            },
            bearer: new MutableBearerLease("token-abc", "test-user"),
            abortSignal: lifetime.signal,
          },
        },
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    expect(sockets[0].sent).toHaveLength(2);

    lifetime.abort("host-replaced");

    const error: unknown = await outcome;
    expect(error).toBeInstanceOf(HostRequestAbortedError);
    expect(
      error instanceof HostRequestAbortedError && error.mayHaveDispatched,
    ).toBe(true);
  });

  it("an abort before the request frame was sent says the request never left", async () => {
    const { factory, sockets } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-abort-before-send",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const lifetime = new AbortController();
    const outcome = client
      .request(
        "host.echo",
        { message: "hi" },
        {
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
          authority: {
            endpoint: {
              hostId: mockLocalHostEntry.hostId,
              websocketUrl: mockLocalHostEntry.websocketUrl,
            },
            bearer: new MutableBearerLease("token-abc", "test-user"),
            abortSignal: lifetime.signal,
          },
        },
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    expect(sockets[0].sent).toHaveLength(1);

    lifetime.abort("host-replaced");

    const error: unknown = await outcome;
    expect(error).toBeInstanceOf(HostRequestAbortedError);
    expect(
      error instanceof HostRequestAbortedError && error.mayHaveDispatched,
    ).toBe(false);
  });

  /**
   * A socket that never opened reports a dial REFUSAL on close, which is
   * correct only when the host is the one that closed it. Every teardown we
   * initiate - an authority abort, or the `finally` close - also produces a
   * close event, and reporting those attributes our own decision to the host.
   *
   * The consequence is not cosmetic: refusals feed the selection authority's
   * death detection, and a healthy host was measured accumulating three
   * suppressed refusals - exactly the death threshold - so there is no
   * headroom for manufactured ones.
   */
  describe("self-closed sockets are not host refusals", () => {
    function makeDialScenario(requestId: string): {
      readonly sockets: RecordedSocket[];
      readonly nextSocket: () => Promise<void>;
      readonly recorder: RecordingEvidence;
      readonly client: WsRpcClient<typeof testRegistry>;
    } {
      const { factory, sockets, nextSocket } = makeFactory();
      const recorder = new RecordingEvidence();
      const client = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => requestId,
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: recorder,
      });
      return { sockets, nextSocket, recorder, client };
    }

    /**
     * Every dial verdict, in order. Asserting on the whole outcome list rather
     * than on the absence of one method keeps a fix that merely swaps refusal
     * for a different manufactured verdict from passing.
     */
    function dialOutcomes(recorder: RecordingEvidence): string[] {
      return recorder.calls
        .map((call) => call.method)
        .filter(
          (method) =>
            method === "reportDialSuccess" ||
            method === "reportDialRefusal" ||
            method === "reportDialHostAbsent" ||
            method === "reportDialTimeout" ||
            method === "reportDialIndeterminate",
        );
    }

    function requestWithSignal(
      client: WsRpcClient<typeof testRegistry>,
      signal: AbortSignal,
    ): Promise<ResponseOfMethod<typeof testRegistry, "host.echo">> {
      return client.request(
        "host.echo",
        { message: "hi" },
        {
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
          authority: {
            endpoint: {
              hostId: mockLocalHostEntry.hostId,
              websocketUrl: mockLocalHostEntry.websocketUrl,
            },
            bearer: new MutableBearerLease("token-abc", "test-user"),
            abortSignal: signal,
          },
        },
      );
    }

    it("an authority abort before open reports one indeterminate dial - the close event is ours", async () => {
      const { sockets, nextSocket, recorder, client } =
        makeDialScenario("req-abort-dial");
      const lifetime = new AbortController();
      const created = nextSocket();
      const pending = requestWithSignal(client, lifetime.signal);
      await created;

      lifetime.abort("host-replaced");
      await expect(pending).rejects.toBeInstanceOf(HostRequestAbortedError);
      // A socket we tore down still delivers a close event, exactly as a real
      // one does. Nothing about it is evidence concerning the host.
      sockets[0].socket.fireClose(1000, "authority-aborted", true);

      // Indeterminate, not silence: the attempt happened and owes one
      // outcome, and the kernel documents this verdict as inert - it advances
      // no counter - so it is diagnostics without death-detection weight.
      expect(dialOutcomes(recorder)).toEqual(["reportDialIndeterminate"]);
    });

    // Boundary pin: the early abort check runs before the socket is built, so
    // an already-aborted authority never dials and a self-closed dial is
    // reachable only mid-dial.
    it("an already-aborted authority never dials, so it cannot report against a host", async () => {
      const { sockets, recorder, client } = makeDialScenario("req-abort-early");
      const lifetime = new AbortController();
      lifetime.abort("host-replaced");

      const pending = requestWithSignal(client, lifetime.signal);
      await expect(pending).rejects.toBeInstanceOf(HostRequestAbortedError);

      // `throwIfAuthorityAborted` runs before the socket is built, so the
      // synchronous `onAbort()` at session construction covers only the race
      // between that check and the listener registration - never a fresh dial.
      expect(sockets).toEqual([]);
      expect(dialOutcomes(recorder)).toEqual([]);
    });

    it("a host-initiated close before open is still reported as a refusal", async () => {
      const { sockets, nextSocket, recorder, client } =
        makeDialScenario("req-refused");
      const created = nextSocket();
      const pending = requestWithSignal(client, new AbortController().signal);
      await created;

      // Nobody on this side asked for this: the connection was refused, or
      // something answered and hung up before the handshake.
      sockets[0].socket.fireClose(1006, "connection refused", false);

      await expect(pending).rejects.toBeInstanceOf(RetryableTransportError);
      expect(dialOutcomes(recorder)).toEqual(["reportDialRefusal"]);
    });

    // Blink race, not a hypothetical: a pre-open `error` event fires, the
    // rejection it produces is awaited by `request()`'s own `finally` (see
    // `session.close(1000, "ok")` in `ws-rpc-client.ts`), and only THEN does
    // `close` arrive for the same failed dial. `selfInitiated` reads as true
    // at that point - our own `close()` ran first - so without
    // `erroredBeforeOpen` this refusal is misreported as `indeterminate` and
    // silently dropped from death detection.
    it("a pre-open error, followed by our own close() reacting to it, is still reported as a refusal", async () => {
      const { sockets, nextSocket, recorder, client } = makeDialScenario(
        "req-error-then-own-close",
      );
      const created = nextSocket();
      const pending = requestWithSignal(client, new AbortController().signal);
      await created;

      sockets[0].socket.fireError("connection refused");
      // Awaiting the rejection lets `request()`'s `finally` run to completion,
      // which calls `session.close()` and sets `closed = true` before the
      // socket's own `close` event below ever fires.
      await expect(pending).rejects.toBeInstanceOf(RetryableTransportError);

      sockets[0].socket.fireClose(1006, "connection refused", false);

      expect(dialOutcomes(recorder)).toEqual(["reportDialRefusal"]);
    });

    it("an authority abort mid-handshake is not a refusal when the platform answers our close with error then close", async () => {
      const { sockets, nextSocket, recorder, client } = makeDialScenario(
        "req-abort-error-close",
      );
      const lifetime = new AbortController();
      const created = nextSocket();
      const pending = requestWithSignal(client, lifetime.signal);
      await created;
      sockets[0].socket.failsHandshakeWhenClosed = true;

      lifetime.abort("host-replaced");

      await expect(pending).rejects.toBeInstanceOf(HostRequestAbortedError);
      expect(dialOutcomes(recorder)).toEqual(["reportDialIndeterminate"]);
    });

    it("dials cancelled mid-handshake never bank refusals toward a host's death", async () => {
      const hostId = mockLocalHostEntry.hostId;
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        // A remote row: the death streak is the same for every host kind, and a
        // local row would add the launch-time ensure the test is not about.
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
        },
        initialIdentityKey: "cancelled-dials",
        poolConfigured: false,
        clock,
      });
      const authorityClient = createInProcessSelectionAuthorityClient(
        authority.engine,
        silentAuthorityLog,
      );
      const kernel = new SelectionEvidenceKernel({
        client: authorityClient,
        now: clock.now,
        log: silentAuthorityLog,
      });
      await kernel.start();
      const { factory, sockets, nextSocket } = makeFactory();
      let nextId = 0;
      const rpc = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => `req-cancelled-dial-${(nextId += 1)}`,
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: kernel,
      });
      const leaseStatus = (): string | undefined =>
        authority.engine.snapshot().leases.find((l) => l.hostId === hostId)
          ?.status;
      try {
        for (let n = 0; n < CONFIRMED_DEATH_REFUSAL_STREAK; n += 1) {
          const lifetime = new AbortController();
          const created = nextSocket();
          const pending = requestWithSignal(rpc, lifetime.signal);
          await created;
          expect(sockets).toHaveLength(n + 1);
          sockets[n].socket.failsHandshakeWhenClosed = true;
          lifetime.abort("query-unmounted");
          await expect(pending).rejects.toBeInstanceOf(HostRequestAbortedError);
        }
        expect(leaseStatus()).toBe("connecting");

        // The streak is exactly as long as the genuine refusals: the aborted
        // dials contributed nothing, so one short of the threshold survives
        // and the threshold itself kills.
        for (let n = 0; n < CONFIRMED_DEATH_REFUSAL_STREAK - 1; n += 1) {
          kernel.reportDialRefusal(hostId, `refusal-${n}`, "local-ws");
        }
        expect(leaseStatus()).toBe("connecting");
        kernel.reportDialRefusal(hostId, "refusal-last", "local-ws");
        expect(leaseStatus()).toBe("dead");
      } finally {
        kernel.dispose();
        authority.dispose();
        authorityClient.dispose();
      }
    });
  });

  it("refcounts the local logical session to one host: overlapping RPCs announce and retract exactly once, on the 0->1 and 1->0 edges only", async () => {
    const { factory, sockets, nextSocket } = makeFactory();
    const recorder = new RecordingEvidence();
    let nextRequestId = 0;
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => `req-${(nextRequestId += 1)}`,
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: recorder,
    });
    const authority = authorityForToken("token-abc");

    // The first call classifies the host. A second call to the same host
    // waits on that dial. A non-advertising ack releases it onto its own
    // socket, and the two sockets are then open together.
    const firstSocket = nextSocket();
    const pending1 = client.request(
      "host.echo",
      { message: "one" },
      {
        idempotencyKey: null,
        authority: authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await firstSocket;
    const pending2 = client.request(
      "host.echo",
      { message: "two" },
      {
        idempotencyKey: null,
        authority: authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    // `claim` returns before `request` awaits, so a second dial would
    // already have called `create`.
    expect(sockets).toHaveLength(1);

    const firstOpen = sockets[0].socket.nextSend();
    sockets[0].socket.fireOpen();
    expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
    await firstOpen;

    const secondSocket = nextSocket();
    const firstRequest = sockets[0].socket.nextSend();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await secondSocket;
    await firstRequest;
    expect(sockets).toHaveLength(2);

    const secondOpen = sockets[1].socket.nextSend();
    sockets[1].socket.fireOpen();

    // Only the 0 -> 1 refcount edge (the first socket's open) announces - the
    // second socket opening while one is already live must NOT re-announce.
    expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
    expect(recorder.callsNamed("sessionLost")).toHaveLength(0);
    await secondOpen;

    const req0 = expectRequestFrame(sockets[0].sent[1]);
    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: req0.requestId,
      method: req0.method,
      schemaVersion: req0.schemaVersion,
      result: { echoed: "ONE" },
      error: null,
    });
    await expect(pending1).resolves.toEqual({ echoed: "ONE" });

    // The other socket is still open (refcount 1 -> 0 has not happened yet) -
    // no retraction on the first completion.
    expect(recorder.callsNamed("sessionLost")).toHaveLength(0);

    const secondRequest = sockets[1].socket.nextSend();
    sockets[1].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await secondRequest;
    const req1 = expectRequestFrame(sockets[1].sent[1]);
    sockets[1].socket.fireMessage({
      kind: "response",
      requestId: req1.requestId,
      method: req1.method,
      schemaVersion: req1.schemaVersion,
      result: { echoed: "TWO" },
      error: null,
    });
    await expect(pending2).resolves.toEqual({ echoed: "TWO" });

    // Only the 1 -> 0 edge (the LAST open socket closing) retracts - one pair
    // total across both RPCs, not one pair per RPC.
    expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
    expect(recorder.callsNamed("sessionLost")).toHaveLength(1);
  });

  it("two client INSTANCES never announce the same local session id - a rebuilt runtime's socket is not retracted by the old socket's close", async () => {
    // Codex #1243: the evidence kernel is renderer-lifetime and keys sessions
    // by id. A per-instance counter restarting at zero made a replacement
    // client announce the same `local-ws:s1` the old one held; the authority
    // deduplicated it, and the old socket's `lost` then tombstoned the shared
    // id - retracting the NEW socket's live evidence.
    const { factory, sockets } = makeFactory();
    const recorder = new RecordingEvidence();
    let nextRequestId = 0;
    const makeClient = () =>
      new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => `req-${(nextRequestId += 1)}`,
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: recorder,
      });
    const authority = authorityForToken("token-abc");

    // Old instance: one socket open, session announced.
    const oldClient = makeClient();
    const pendingOld = oldClient.request(
      "host.echo",
      { message: "old" },
      {
        idempotencyKey: null,
        authority: authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();

    // Runtime rebuilt: a NEW instance opens its own socket to the same host
    // while the old one is still open.
    const newClient = makeClient();
    const pendingNew = newClient.request(
      "host.echo",
      { message: "new" },
      {
        idempotencyKey: null,
        authority: authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await flush();
    sockets[1].socket.fireOpen();
    await flush();

    const established = recorder.calls.filter(
      (call) => call.method === "sessionEstablished",
    );
    expect(established).toHaveLength(2);
    const [oldSession, newSession] = established;
    if (oldSession === undefined || newSession === undefined) {
      throw new Error("expected two announcements");
    }
    // The load-bearing claim: distinct ids across instances.
    expect(newSession.sessionId).not.toBe(oldSession.sessionId);

    // The old socket closes: only ITS id is retracted.
    sockets[0].socket.fireClose(1006, "old socket gone", false);
    await expect(pendingOld).rejects.toBeInstanceOf(RetryableTransportError);
    const lost = recorder.calls.filter((call) => call.method === "sessionLost");
    expect(lost).toHaveLength(1);
    expect(lost[0]?.sessionId).toBe(oldSession.sessionId);
    expect(lost[0]?.sessionId).not.toBe(newSession.sessionId);

    // Leave the new socket's request settled so nothing dangles.
    sockets[1].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    const req = expectRequestFrame(sockets[1].sent[1]);
    sockets[1].socket.fireMessage({
      kind: "response",
      requestId: req.requestId,
      method: req.method,
      schemaVersion: req.schemaVersion,
      result: { echoed: "NEW" },
      error: null,
    });
    await expect(pendingNew).resolves.toEqual({ echoed: "NEW" });
  });

  it("a socket aborted after opening decrements the refcount without leaking it - the next RPC to the same host still gets a fresh 0->1 announcement", async () => {
    const { factory, sockets } = makeFactory();
    const recorder = new RecordingEvidence();
    let nextRequestId = 0;
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => `req-${(nextRequestId += 1)}`,
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: recorder,
    });
    const lifetime = new AbortController();
    const pending = client.request(
      "host.echo",
      { message: "hi" },
      {
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
        authority: {
          endpoint: {
            hostId: mockLocalHostEntry.hostId,
            websocketUrl: mockLocalHostEntry.websocketUrl,
          },
          bearer: new MutableBearerLease("token-abc", "test-user"),
          abortSignal: lifetime.signal,
        },
      },
    );
    await flush();
    expect(sockets).toHaveLength(1);
    sockets[0].socket.fireOpen();
    await flush();
    expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);

    lifetime.abort("host-replaced");
    await expect(pending).rejects.toBeInstanceOf(HostRequestAbortedError);

    // The socket had genuinely opened (raised the refcount) before the abort
    // closed it - the abort path must still decrement it, or the count would
    // stay stuck at 1 and no later RPC would ever re-announce.
    expect(recorder.callsNamed("sessionLost")).toHaveLength(1);

    const pending2 = client.request(
      "host.echo",
      { message: "hi again" },
      {
        idempotencyKey: null,
        authority: authorityForToken("token-abc"),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await flush();
    expect(sockets).toHaveLength(2);
    sockets[1].socket.fireOpen();
    await flush();

    // A fresh 0 -> 1 edge, not a no-op on an already-nonzero count.
    expect(recorder.callsNamed("sessionEstablished")).toHaveLength(2);

    sockets[1].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    const req1 = expectRequestFrame(sockets[1].sent[1]);
    sockets[1].socket.fireMessage({
      kind: "response",
      requestId: req1.requestId,
      method: req1.method,
      schemaVersion: req1.schemaVersion,
      result: { echoed: "HI AGAIN" },
      error: null,
    });
    await expect(pending2).resolves.toEqual({ echoed: "HI AGAIN" });
    expect(recorder.callsNamed("sessionLost")).toHaveLength(2);
  });

  it("rejects before dialing when no authenticated request context is available", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: null,
      requestId: "req-no-auth",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    await expect(
      client.request("host.echo", { message: "hi" }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        error.code === "RPC_ERROR" &&
        error.requestId === "req-no-auth" &&
        error.message.includes(
          "No bearer available for this credential lease",
        ) &&
        !error.message.includes("test-user"),
    );
    expect(sockets).toHaveLength(0);
  });

  it("rejects before dialing when the request-context credential lease is released", async () => {
    const { factory, sockets } = makeFactory();
    const ctx = makeRequestContext("token-abc");
    ctx.release();
    const client = new BoundWsRpcClient(
      new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => "req-released",
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      }),
      authorityForBearer(ctx.credentials),
    );

    await expect(
      client.request("host.echo", { message: "hi" }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        error.code === "RPC_ERROR" &&
        error.requestId === "req-released" &&
        error.message.includes("Credential lease"),
    );
    expect(sockets).toHaveLength(0);
  });

  it("decodes a host INCOMPATIBLE fatalError frame into HostRpcError", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-incompat",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();

    sockets[0].socket.fireMessage({
      kind: "fatalError",
      details: {
        code: "INCOMPATIBLE",
        reason: "Incompatible methods: host.echo",
        incompatibleMethods: [
          {
            method: "host.echo",
            clientCanonical: { major: 1, minor: 0 },
            hostCanonical: { major: 2, minor: 0 },
            blocking: "no-bridge",
          },
        ],
        upgradeGuidance: {
          clientShouldUpgrade: true,
          hostShouldUpgrade: false,
        },
      },
    });
    sockets[0].socket.fireClose(4001, "incompatible", true);

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      if (!(error instanceof HostRpcError)) {
        return false;
      }
      return (
        error.code === "INCOMPATIBLE" &&
        error.requestId === "req-incompat" &&
        error.method === "host.echo" &&
        error.fatalDetails !== null &&
        error.fatalDetails.code === "INCOMPATIBLE" &&
        Array.isArray(error.fatalDetails.incompatibleMethods)
      );
    });
  });

  it("decodes a host UNAUTHORIZED fatalError frame", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "bad-token",
      requestId: "req-unauth",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.status", {});
    await flush();
    sockets[0].socket.fireOpen();
    await flush();

    sockets[0].socket.fireMessage({
      kind: "fatalError",
      details: {
        code: "UNAUTHORIZED",
        reason: "Bearer token rejected",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    sockets[0].socket.fireClose(4401, "unauthorized", true);

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        error.code === "UNAUTHORIZED" &&
        error.fatalDetails !== null &&
        error.fatalDetails.code === "UNAUTHORIZED"
      );
    });
  });

  it("emits a client fatalError frame when its mirror compatibility check fails", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-mirror",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();

    sockets[0].socket.fireMessage({
      kind: "openAck",
      manifest: {},
      optionalManifest: {
        "host.echo": { major: 1, minor: 0 },
      },
    });

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        error.code === "INCOMPATIBLE" &&
        error.fatalDetails !== null
      );
    });

    expect(sockets[0].sent).toHaveLength(2);
    const terminal = expectTerminalFrame(sockets[0].sent[1]);
    expect(terminal.details.code).toBe("INCOMPATIBLE");
    expect(sockets[0].socket.closed).toEqual({ code: 1000, reason: "ok" });
  });

  it("rejects with RPC_ERROR when a response carries a mismatched requestId", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-correlated",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();

    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "different",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "X" },
      error: null,
    });

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        error.code === "RPC_ERROR" &&
        error.requestId === "req-correlated"
      );
    });
  });

  it("maps a dial failure (transport unreachable) to RPC_ERROR", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-dial-fail",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireError("ECONNREFUSED");
    sockets[0].socket.fireClose(1006, "abnormal", false);

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        error.code === "RPC_ERROR" &&
        error.method === "host.echo" &&
        error.requestId === "req-dial-fail"
      );
    });
    expect(sockets[0].socket.sent).toHaveLength(0);
  });

  it("classifies a handshake (pre-openAck) frame timeout as retryable", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-handshake-retryable",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 25,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();

    await expect(pending).rejects.toBeInstanceOf(RetryableTransportError);
  });

  it("retries the new host's typed post-open request timeout", async () => {
    await expectPostOpenTimeoutRecovery({
      kind: "fatalError",
      details: {
        code: "RPC_REQUEST_TIMEOUT",
        reason: "Timed out waiting for 'request' frame after openAck (30000ms)",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      },
    });
  });

  it("recovers the legacy UNAUTHORIZED post-open timeout without revalidating auth", async () => {
    await expectPostOpenTimeoutRecovery({
      kind: "fatalError",
      details: {
        code: "UNAUTHORIZED",
        reason: "Timed out waiting for 'request' frame after openAck (30000ms)",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
  });

  /**
   * Issue #726: when the client's response timer fires before the host's
   * post-open no-dispatch attestation, the socket is held open for a bounded
   * remainder of the host attestation window rather than closing over an
   * ambiguous in-flight request. These cases pin the production CLI/GUI timer
   * orderings and the safety boundary around the grace.
   *
   * The behaviour cases inject the window as a literal rather than importing
   * HOST_POST_OPEN_ATTESTATION_WINDOW_MS, so they pin the contract instead of
   * restating whatever production currently ships. The first case below is the
   * one exception - it exists precisely to tie the shipped constant to the stall
   * class the rest of the block models.
   */
  describe("post-open attestation grace (production ordering)", () => {
    const HOST_ATTESTATION_WINDOW_MS = 50_000;
    const HOST_POST_OPEN_DEADLINE_MS = 30_000;
    const CLI_FRAME_TIMEOUT_MS = 15_000;
    const GUI_FRAME_TIMEOUT_MS = 30_000;
    /** Stalled-host attestation wall time modelled by issue #726 (~45s awake). */
    const STALLED_HOST_ATTESTATION_AT_MS = 45_000;
    const LONG_POLL_RESPONSE_TIMEOUT_MS = 16 * 60 * 1_000;
    /** Floor delivery leg after any post-send timeout (matches production slack). */
    const ATTESTATION_DELIVERY_SLACK_MS = 5_000;
    /** Overshoot past a delivery leg that counts as suspension, not mere jitter. */
    const SUSPENSION_OVERSHOOT_TOLERANCE_MS = 1_000;
    /** Wall-clock jump used to model suspend while a delivery timer is pending. */
    const SUSPEND_JUMP_MS = 10 * 60 * 1_000;
    /**
     * Late delivery re-arms have no count cap. Crossing the former limit of 3
     * decisively (5+) pins that removal while still ending on active time.
     */
    const REPEATED_SUSPENSION_CYCLES = 5;

    const typedPostOpenTimeoutFatal: HostFrame = {
      kind: "fatalError",
      details: {
        code: "RPC_REQUEST_TIMEOUT",
        reason: "Timed out waiting for 'request' frame after openAck (30000ms)",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      },
    };

    const legacyPostOpenTimeoutFatal: HostFrame = {
      kind: "fatalError",
      details: {
        code: "UNAUTHORIZED",
        reason: "Timed out waiting for 'request' frame after openAck (30000ms)",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    };

    async function flushFake(): Promise<void> {
      await vi.advanceTimersByTimeAsync(0);
    }

    async function driveUntilRequestSent(
      sockets: RecordedSocket[],
    ): Promise<void> {
      await flushFake();
      expect(sockets).toHaveLength(1);
      sockets[0].socket.fireOpen();
      await flushFake();
      sockets[0].socket.fireMessage(
        openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
      );
      await flushFake();
      expect(expectRequestFrame(sockets[0].sent[1])).toBeDefined();
    }

    async function completeRetriedSocket(
      sockets: RecordedSocket[],
      socketIndex: number,
    ): Promise<void> {
      sockets[socketIndex].socket.fireOpen();
      await flushFake();
      sockets[socketIndex].socket.fireMessage(
        openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
      );
      await flushFake();
      const replacementRequest = expectRequestFrame(
        sockets[socketIndex].sent[1],
      );
      sockets[socketIndex].socket.fireMessage({
        kind: "response",
        requestId: replacementRequest.requestId,
        method: replacementRequest.method,
        schemaVersion: replacementRequest.schemaVersion,
        result: { echoed: "HI" },
        error: null,
      });
      await flushFake();
    }

    function makeGraceRecoveryStack(options: {
      readonly factory: IWebSocketFactory;
      readonly frameTimeoutMs: number;
      readonly hostAttestationWindowMs: number;
    }): {
      readonly client: IHostMessenger<typeof testRegistry>;
      readonly authCalls: { count: number };
      readonly authority: HostRequestAuthority;
    } {
      let requestNumber = 0;
      const raw = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => {
          requestNumber += 1;
          return `req-grace-${requestNumber}`;
        },
        webSocketFactory: options.factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: options.frameTimeoutMs,
        hostAttestationWindowMs: options.hostAttestationWindowMs,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const authCalls = { count: 0 };
      const authAware = createAuthAwareMessenger<typeof testRegistry>(
        raw,
        {
          revalidateExpectedBearer: async () => {
            authCalls.count += 1;
            return "rotated";
          },
        },
        "always",
      );
      const client: IHostMessenger<typeof testRegistry> =
        createRetryingMessenger<typeof testRegistry>(authAware, {
          maxRetries: 1,
          initialDelayMs: 0,
          maxDelayMs: 0,
          sleep: () => Promise.resolve(),
          random: () => 0,
        });
      return {
        client,
        authCalls,
        authority: authorityForToken("token-abc"),
      };
    }

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: false });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("ships a window that outlasts the stall class the recovery cases model", () => {
      // Every other case here injects its own window, so nothing else in this
      // suite fails if the shipped constant is lowered - only the CLI's
      // composition-root test would, and the GUI has no equivalent. A host that
      // stalls past this window never gets to attest, and the call stays
      // ambiguous: the value is a safety decision, not a tuning knob.
      expect(HOST_POST_OPEN_ATTESTATION_WINDOW_MS).toBeGreaterThan(
        STALLED_HOST_ATTESTATION_AT_MS,
      );
      // Below the largest production response deadline there would be no grace
      // at all, since the grace is the window minus the caller's own wait.
      expect(HOST_POST_OPEN_ATTESTATION_WINDOW_MS).toBeGreaterThan(
        GUI_FRAME_TIMEOUT_MS,
      );
    });

    it("CLI ordering: client 15s timeout then host typed attestation at 30s recovers on a fresh socket", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authCalls, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await driveUntilRequestSent(sockets);

      // Client response deadline fires first at 15s; grace = 50_000 - 15_000.
      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets).toHaveLength(1);
      expect(sockets[0].socket.closed).toBeNull();

      // Host post-open deadline at 30s lands during grace.
      await vi.advanceTimersByTimeAsync(
        HOST_POST_OPEN_DEADLINE_MS - CLI_FRAME_TIMEOUT_MS,
      );
      sockets[0].socket.fireMessage(typedPostOpenTimeoutFatal);
      await flushFake();

      for (let attempt = 0; attempt < 10 && sockets.length < 2; attempt += 1) {
        await flushFake();
      }
      expect(sockets).toHaveLength(2);
      expect(authCalls.count).toBe(0);

      await completeRetriedSocket(sockets, 1);
      await expect(pending).resolves.toEqual({ echoed: "HI" });
    });

    it("GUI ordering: client 30s timeout then legacy attestation inside 20s grace recovers without auth revalidation", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authCalls, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: GUI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await driveUntilRequestSent(sockets);

      // Client deadline equals the host's 30s post-open timer; grace = 20s.
      await vi.advanceTimersByTimeAsync(GUI_FRAME_TIMEOUT_MS);
      expect(sockets).toHaveLength(1);
      expect(sockets[0].socket.closed).toBeNull();

      // Host fatal arrives a moment later, still inside the remaining 20s grace.
      await vi.advanceTimersByTimeAsync(1);
      sockets[0].socket.fireMessage(legacyPostOpenTimeoutFatal);
      await flushFake();

      for (let attempt = 0; attempt < 10 && sockets.length < 2; attempt += 1) {
        await flushFake();
      }
      expect(sockets).toHaveLength(2);
      // Legacy UNAUTHORIZED spelling must not trigger auth revalidation.
      expect(authCalls.count).toBe(0);

      await completeRetriedSocket(sockets, 1);
      await expect(pending).resolves.toEqual({ echoed: "HI" });
    });

    it("GUI delayed equal-deadline: stalled-host attestation at 45s still recovers within the 50s window", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authCalls, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: GUI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await driveUntilRequestSent(sockets);

      // Client fires first at 30s; grace = 50_000 - 30_000 = 20s (expires at 50s).
      await vi.advanceTimersByTimeAsync(GUI_FRAME_TIMEOUT_MS);
      expect(sockets).toHaveLength(1);
      expect(sockets[0].socket.closed).toBeNull();

      // Stalled host: overdue post-open timer only runs on resume ~45s total
      // (~15s into the 20s grace). Discriminates the 50s window from the old 35s
      // window, under which grace would already have expired at 35s.
      await vi.advanceTimersByTimeAsync(
        STALLED_HOST_ATTESTATION_AT_MS - GUI_FRAME_TIMEOUT_MS,
      );
      expect(sockets[0].socket.closed).toBeNull();
      sockets[0].socket.fireMessage(typedPostOpenTimeoutFatal);
      await flushFake();

      for (let attempt = 0; attempt < 10 && sockets.length < 2; attempt += 1) {
        await flushFake();
      }
      expect(sockets).toHaveLength(2);
      expect(authCalls.count).toBe(0);

      await completeRetriedSocket(sockets, 1);
      await expect(pending).resolves.toEqual({ echoed: "HI" });
    });

    it("grace expiry with no attestation rejects as non-retryable HostTransportFailureError without a second dial", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      // Attach before timers fire so the rejection is not unhandled under fake timers.
      const rejection = expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostTransportFailureError &&
          !(error instanceof RetryableTransportError) &&
          error.message.includes(
            `frame timed out after ${CLI_FRAME_TIMEOUT_MS}ms`,
          ),
      );
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      // Exhaust the remainder of the 50s window (grace = 35s). No attestation.
      await vi.advanceTimersByTimeAsync(
        HOST_ATTESTATION_WINDOW_MS - CLI_FRAME_TIMEOUT_MS,
      );
      await rejection;
      expect(sockets).toHaveLength(1);
    });

    // The host answering this request is the one thing that can outrank the
    // recorded timeout besides the no-dispatch attestation: it ran the call and
    // said what happened, so the deadline the client set for itself describes
    // nothing any more. Failing over a success frame sitting on this very
    // socket is what made `traycer agent send` report an unreachable host for a
    // message the host had delivered.
    it("a late response to this request during grace resolves the call", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeClient({
        factory,
        authToken: "t",
        requestId: "req-grace-late-response",
        dialTimeoutMs: 1_000,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request("host.echo", { message: "x" });
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: requestFrame.requestId,
        method: requestFrame.method,
        schemaVersion: requestFrame.schemaVersion,
        result: { echoed: "LATE" },
        error: null,
      });
      await expect(pending).resolves.toEqual({ echoed: "LATE" });
      // No redial: the answer arrived on the connection that was still held.
      expect(sockets).toHaveLength(1);
    });

    // The correlation is what keeps the arm above honest. A response for some
    // other request says nothing about this one, so it must leave the ambiguous
    // timeout standing rather than replace it with a definite failure.
    it("a late response correlated to another request keeps the ambiguous timeout", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeClient({
        factory,
        authToken: "t",
        requestId: "req-grace-foreign-response",
        dialTimeoutMs: 1_000,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request("host.echo", { message: "x" });
      const rejection = expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostTransportFailureError &&
          !(error instanceof RetryableTransportError) &&
          error.message.includes(
            `frame timed out after ${CLI_FRAME_TIMEOUT_MS}ms`,
          ),
      );
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: `${requestFrame.requestId}-someone-else`,
        method: requestFrame.method,
        schemaVersion: requestFrame.schemaVersion,
        result: { echoed: "NOT MINE" },
        error: null,
      });
      await rejection;
    });

    // A host error envelope is an answer too: the host ran the call and
    // reported that it failed, which the caller must see instead of a
    // transport failure it can retry.
    it("a late response carrying a host error envelope settles as that host error", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeClient({
        factory,
        authToken: "t",
        requestId: "req-grace-late-error",
        dialTimeoutMs: 1_000,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request("host.echo", { message: "x" });
      const rejection = expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostRpcError &&
          !(error instanceof HostTransportFailureError) &&
          error.message === "agent not found",
      );
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: requestFrame.requestId,
        method: requestFrame.method,
        schemaVersion: requestFrame.schemaVersion,
        result: null,
        error: { code: "E_AGENT_NOT_FOUND", message: "agent not found" },
      });
      await rejection;
    });

    it("an unrelated retryable-marked fatal during grace does not become retryable", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeClient({
        factory,
        authToken: "t",
        requestId: "req-grace-unrelated-fatal",
        dialTimeoutMs: 1_000,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request("host.echo", { message: "x" });
      const rejection = expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostTransportFailureError &&
          !(error instanceof RetryableTransportError) &&
          error.message.includes(
            `frame timed out after ${CLI_FRAME_TIMEOUT_MS}ms`,
          ),
      );
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      // Without this the fatal would land on an already-closed socket and the
      // assertion below would hold for the wrong reason.
      expect(sockets[0].socket.closed).toBeNull();

      sockets[0].socket.fireMessage({
        kind: "fatalError",
        details: {
          code: "HOST_BUSY_AFTER_DISPATCH",
          reason: "host became busy after dispatch",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        },
      });
      await rejection;
    });

    /**
     * The exact-legacy no-dispatch matcher requires all three guards:
     * code === "UNAUTHORIZED", reason start-anchor, and reason end-anchor.
     * Promoting a near-miss into RetryableTransportError would redial a
     * non-idempotent method. Each row kills one guard if removed.
     */
    const EXACT_LEGACY_TIMEOUT_REASON =
      "Timed out waiting for 'request' frame after openAck (30000ms)";

    it.each([
      {
        name: "trailing text under UNAUTHORIZED",
        code: "UNAUTHORIZED",
        reason: `${EXACT_LEGACY_TIMEOUT_REASON} — token expired mid-flight`,
      },
      {
        name: "leading text under UNAUTHORIZED",
        code: "UNAUTHORIZED",
        reason: `Session rejected: ${EXACT_LEGACY_TIMEOUT_REASON}`,
      },
      {
        name: "exact historical reason under FORBIDDEN",
        code: "FORBIDDEN",
        reason: EXACT_LEGACY_TIMEOUT_REASON,
      },
    ] as const)(
      "near-miss legacy attestation ($name) during grace stays non-retryable without a second dial",
      async ({ code, reason }) => {
        const { factory, sockets } = makeFactory();
        const { client, authCalls, authority } = makeGraceRecoveryStack({
          factory,
          frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
          hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
        });

        const pending = client.request(
          "host.echo",
          { message: "hi" },
          {
            idempotencyKey: null,
            authority: authority,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
          },
        );
        const rejection = expect(pending).rejects.toSatisfy(
          (error: unknown) =>
            error instanceof HostTransportFailureError &&
            !(error instanceof RetryableTransportError) &&
            error.message.includes(
              `frame timed out after ${CLI_FRAME_TIMEOUT_MS}ms`,
            ),
        );
        await driveUntilRequestSent(sockets);

        await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
        expect(sockets[0].socket.closed).toBeNull();

        sockets[0].socket.fireMessage({
          kind: "fatalError",
          details: {
            code,
            reason,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        });
        await rejection;
        expect(sockets).toHaveLength(1);
        expect(authCalls.count).toBe(0);
      },
    );

    /**
     * Models suspend after the response deadline has already armed grace, then
     * a wake batch that runs the overdue *window* leg first. Before the
     * two-leg fix that callback closed the socket immediately; now it only
     * arms the delivery leg, so the host's equally overdue attestation can
     * still land.
     *
     * CLI 15s wait / 50s window: window leg is 30s (fires at t=45s), delivery
     * leg is 5s (would fail at t=50s). Advancing to the window-leg fire is the
     * discriminator - the socket must still be open.
     */
    it("suspend after grace armed: window-leg callback on wake keeps the socket open for typed attestation recovery", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authCalls, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await driveUntilRequestSent(sockets);

      // Response deadline → grace armed (window 30s + delivery 5s).
      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets).toHaveLength(1);
      expect(sockets[0].socket.closed).toBeNull();

      // Window leg fires (t=45s). Models the wake batch running the overdue
      // client callback first; the socket must still be open so the host's
      // equally overdue attestation can still arrive on this connection.
      await vi.advanceTimersByTimeAsync(
        HOST_ATTESTATION_WINDOW_MS -
          CLI_FRAME_TIMEOUT_MS -
          ATTESTATION_DELIVERY_SLACK_MS,
      );
      expect(sockets[0].socket.closed).toBeNull();

      sockets[0].socket.fireMessage(typedPostOpenTimeoutFatal);
      await flushFake();

      for (let attempt = 0; attempt < 10 && sockets.length < 2; attempt += 1) {
        await flushFake();
      }
      expect(sockets).toHaveLength(2);
      expect(authCalls.count).toBe(0);

      await completeRetriedSocket(sockets, 1);
      await expect(pending).resolves.toEqual({ echoed: "HI" });
    }); /**
     * Long-poll budgets (e.g. providers.awaitLogin at 16 min) outlast the 50s
     * window. They no longer get zero grace: the response-timeout callback
     * still arms a finite delivery floor so a late-firing host attestation can
     * recover on a fresh socket when the client callback wins on wake.
     */
    it("long-poll deadline overdue on wake keeps a delivery floor and recovers on typed attestation", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authCalls, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.requestWithResponseTimeout(
        "host.echo",
        { message: "slow" },
        LONG_POLL_RESPONSE_TIMEOUT_MS,
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await driveUntilRequestSent(sockets);

      // Advance the full long-poll budget so the response-timeout callback wins
      // on wake. Discriminator: socket stays open (delivery floor armed).
      await vi.advanceTimersByTimeAsync(LONG_POLL_RESPONSE_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      sockets[0].socket.fireMessage(typedPostOpenTimeoutFatal);
      await flushFake();

      for (let attempt = 0; attempt < 10 && sockets.length < 2; attempt += 1) {
        await flushFake();
      }
      expect(sockets).toHaveLength(2);
      expect(authCalls.count).toBe(0);

      await completeRetriedSocket(sockets, 1);
      await expect(pending).resolves.toEqual({ echoed: "HI" });
    });

    it("suspend during delivery leg: overdue expiry on wake keeps the socket open for typed attestation recovery", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authCalls, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await driveUntilRequestSent(sockets);

      // Response deadline → grace armed; window leg → delivery leg armed (t=45s).
      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      await vi.advanceTimersByTimeAsync(
        HOST_ATTESTATION_WINDOW_MS -
          CLI_FRAME_TIMEOUT_MS -
          ATTESTATION_DELIVERY_SLACK_MS,
      );
      expect(sockets[0].socket.closed).toBeNull();

      // Suspend while the delivery timer is pending, then let it fire overdue.
      vi.setSystemTime(Date.now() + SUSPEND_JUMP_MS);
      await vi.advanceTimersByTimeAsync(ATTESTATION_DELIVERY_SLACK_MS);
      // Discriminator: late-fire forgiveness re-armed the delivery leg.
      expect(sockets[0].socket.closed).toBeNull();

      sockets[0].socket.fireMessage(typedPostOpenTimeoutFatal);
      await flushFake();

      for (let attempt = 0; attempt < 10 && sockets.length < 2; attempt += 1) {
        await flushFake();
      }
      expect(sockets).toHaveLength(2);
      expect(authCalls.count).toBe(0);

      await completeRetriedSocket(sockets, 1);
      await expect(pending).resolves.toEqual({ echoed: "HI" });
    });

    it("long-poll delivery-floor grace is finite: expires as original non-retryable timeout without a second dial", async () => {
      const { factory, sockets } = makeFactory();
      const { client, authority } = makeGraceRecoveryStack({
        factory,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.requestWithResponseTimeout(
        "host.echo",
        { message: "slow" },
        LONG_POLL_RESPONSE_TIMEOUT_MS,
        {
          idempotencyKey: null,
          authority: authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      const rejection = expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostTransportFailureError &&
          !(error instanceof RetryableTransportError) &&
          error.message.includes(
            `frame timed out after ${LONG_POLL_RESPONSE_TIMEOUT_MS}ms`,
          ),
      );
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(LONG_POLL_RESPONSE_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      // Delivery floor only; nothing arrives → original ambiguous timeout.
      await vi.advanceTimersByTimeAsync(ATTESTATION_DELIVERY_SLACK_MS);
      await rejection;
      expect(sockets).toHaveLength(1);
    });
    it("close during grace keeps the original ambiguous response timeout without a second dial", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeClient({
        factory,
        authToken: "t",
        requestId: "req-grace-sticky-close",
        dialTimeoutMs: 1_000,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
      });

      const pending = client.request("host.echo", { message: "x" });
      const rejection = expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostTransportFailureError &&
          !(error instanceof RetryableTransportError) &&
          error.message.includes(
            `frame timed out after ${CLI_FRAME_TIMEOUT_MS}ms`,
          ) &&
          !error.message.includes("WebSocket closed before next frame") &&
          !error.message.includes("WebSocket transport error:") &&
          !error.message.includes("Malformed host frame:"),
      );
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      sockets[0].socket.fireClose(1006, "abnormal", false);
      await rejection;
      expect(sockets).toHaveLength(1);
      // failAll must dispose the armed grace timer (window/delivery leg).
      expect(vi.getTimerCount()).toBe(0);
    });
    it("zero attestation window settles a post-send response timeout at the caller deadline with no delivery tail", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeClient({
        factory,
        authToken: "t",
        requestId: "req-grace-zero-window",
        dialTimeoutMs: 1_000,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: 0,
      });

      const pending = client.request("host.echo", { message: "x" });
      const rejection = expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostTransportFailureError &&
          !(error instanceof RetryableTransportError) &&
          error.message.includes(
            `frame timed out after ${CLI_FRAME_TIMEOUT_MS}ms`,
          ),
      );
      await driveUntilRequestSent(sockets);

      // Shared-transport half of the fast-fail guarantee: with window 0 the
      // rejection settles at exactly the caller's deadline (no delivery floor).
      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      await rejection;
      expect(sockets).toHaveLength(1);
    });

    it("aborting the authority during grace settles with HostRequestAbortedError and closes the socket", async () => {
      const { factory, sockets } = makeFactory();
      const lifetime = new AbortController();
      const client = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => "req-grace-abort",
        webSocketFactory: factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: CLI_FRAME_TIMEOUT_MS,
        hostAttestationWindowMs: HOST_ATTESTATION_WINDOW_MS,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
          authority: {
            endpoint: {
              hostId: mockLocalHostEntry.hostId,
              websocketUrl: mockLocalHostEntry.websocketUrl,
            },
            bearer: new MutableBearerLease("token-abc", "test-user"),
            abortSignal: lifetime.signal,
          },
        },
      );
      const rejection = expect(pending).rejects.toBeInstanceOf(
        HostRequestAbortedError,
      );
      await driveUntilRequestSent(sockets);

      await vi.advanceTimersByTimeAsync(CLI_FRAME_TIMEOUT_MS);
      expect(sockets[0].socket.closed).toBeNull();

      lifetime.abort("host-replaced");
      await rejection;
      expect(sockets[0].socket.closed).toEqual({
        code: 1000,
        reason: "authority-aborted",
      });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("does NOT classify a post-send response timeout as retryable", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-postsend",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 25,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    // The request frame is now on the wire; the response never arrives.
    expect(expectRequestFrame(sockets[0].sent[1])).toBeDefined();

    await expect(pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostTransportFailureError &&
        !(error instanceof RetryableTransportError) &&
        error.message.includes("frame timed out"),
    );
  });

  it("does NOT retry an arbitrary host-marked fatal after request dispatch", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-postsend-fatal",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    expect(expectRequestFrame(sockets[0].sent[1])).toBeDefined();

    sockets[0].socket.fireMessage({
      kind: "fatalError",
      details: {
        code: "HOST_BUSY_AFTER_DISPATCH",
        reason: "host became busy after dispatch",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      },
    });

    await expect(pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        !(error instanceof RetryableTransportError) &&
        error.fatalDetails?.code === "HOST_BUSY_AFTER_DISPATCH",
    );
  });

  it("requestWithResponseTimeout waits past the default frame timeout for a long-poll response", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-longpoll",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 25,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.requestWithResponseTimeout(
      "host.echo",
      { message: "slow" },
      5_000,
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();
    expect(expectRequestFrame(sockets[0].sent[1])).toBeDefined();

    // Stay silent well past the 25ms transport default - a long-poll
    // response legitimately arrives later than the frame timeout.
    await new Promise<void>((resolve) => setTimeout(resolve, 100));

    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "req-longpoll",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "SLOW" },
      error: null,
    });

    await expect(pending).resolves.toEqual({ echoed: "SLOW" });
  });

  it("requestWithResponseTimeout keeps the default frame timeout for the handshake", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-longpoll-handshake",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 25,
      hostAttestationWindowMs: undefined,
    });

    // The extended budget covers ONLY the response wait - a host that never
    // answers `openAck` is unreachable and must still fail at the default.
    const pending = client.requestWithResponseTimeout(
      "host.echo",
      { message: "x" },
      60_000,
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();

    await expect(pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        error.message.includes("frame timed out after 25ms"),
    );
  });

  it("requestWithResponseTimeout still times out once the extended budget elapses", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-longpoll-elapsed",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 25,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.requestWithResponseTimeout(
      "host.echo",
      { message: "x" },
      50,
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();

    await expect(pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        !(error instanceof RetryableTransportError) &&
        error.message.includes("frame timed out after 50ms"),
    );
  });

  it("does NOT classify a malformed frame as retryable", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-malformed-nonretry",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireRawMessage("{ not json");

    await expect(pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        !(error instanceof HostTransportFailureError) &&
        error.message.includes("Malformed host frame:"),
    );
  });

  it("propagates a host error envelope on the response frame", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-error-env",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();

    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "req-error-env",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: null,
      error: { code: "DOWNGRADE_UNSUPPORTED", message: "no bridge" },
    });

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        error.code === "DOWNGRADE_UNSUPPORTED" &&
        error.message === "no bridge" &&
        error.holders === null
      );
    });
  });

  it("preserves WORKTREE_BUSY holders from a response error envelope", async () => {
    const holders = [
      {
        ownerRef: {
          epicId: "epic-1",
          ownerKind: "chat" as const,
          ownerId: "chat-1",
        },
        holdKind: "chat-turn" as const,
        activity: "working" as const,
        label: "Chat is mid-turn",
      },
    ];
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-busy-holders",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();

    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "req-busy-holders",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: null,
      error: {
        code: "WORKTREE_BUSY",
        message: "in use",
        holders,
      },
    });

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        error.code === "WORKTREE_BUSY" &&
        error.message === "in use" &&
        error.holders !== null &&
        JSON.stringify(error.holders) === JSON.stringify(holders)
      );
    });
  });

  it("rejects a WORKTREE_BUSY envelope with malformed holders promptly, keeping code/message", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-busy-malformed",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();

    sockets[0].socket.fireRawMessage(
      JSON.stringify({
        kind: "response",
        requestId: "req-busy-malformed",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        result: null,
        error: {
          code: "WORKTREE_BUSY",
          message: "in use",
          holders: [{ not: "a holder" }],
        },
      }),
    );

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        !(error instanceof HostTransportFailureError) &&
        error.code === "WORKTREE_BUSY" &&
        error.message === "in use" &&
        error.holders === null &&
        !error.message.includes("Malformed host frame")
      );
    });
  });

  it("still accepts a non-busy error envelope whose holders field is malformed", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "t",
      requestId: "req-other-malformed",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage(
      openAckWithOptionalHostEcho({ major: 1, minor: 0 }),
    );
    await flush();

    sockets[0].socket.fireRawMessage(
      JSON.stringify({
        kind: "response",
        requestId: "req-other-malformed",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        result: null,
        error: {
          code: "RPC_ERROR",
          message: "resolver failed",
          holders: [{ not: "a holder" }],
        },
      }),
    );

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        !(error instanceof HostTransportFailureError) &&
        error.code === "RPC_ERROR" &&
        error.message === "resolver failed" &&
        error.holders === null &&
        !error.message.includes("Malformed host frame")
      );
    });
  });

  it("falls back to a floor method when an optional method is absent", async () => {
    const fallbackV10 = defineRpcContract({
      method: "host.syntheticFallback",
      schemaVersion: { major: 1, minor: 0 } as const,
      requestSchema: z.object({ label: z.string() }),
      responseSchema: z.object({ summary: z.string() }),
    });
    const fallbackRegistry = defineFloorAwareVersionedRpcRegistry(
      ["host.status"] as const,
      {
        "host.status": {
          1: {
            latestMinor: 0,
            versions: {
              0: { contract: statusV10, upgradeFromPreviousVersion: null },
            },
            downgradePathsFromLatest: {},
          },
        },
        "host.syntheticFallback": {
          degrade: defineFallbackMethodDegrade<
            typeof fallbackV10,
            typeof statusV10,
            "host.status"
          >({
            kind: "fallback",
            to: { method: "host.status", major: 1, minor: 0 },
            adaptRequest: () => ({}),
            adaptResponse: (response) => ({
              summary: response.ready ? "ready" : "not-ready",
            }),
          }),
          1: {
            latestMinor: 0,
            versions: {
              0: { contract: fallbackV10, upgradeFromPreviousVersion: null },
            },
            downgradePathsFromLatest: {},
          },
        },
      },
    );
    const { factory, sockets } = makeFactory();
    const ctx = makeRequestContext("t");
    const client = new BoundWsRpcClient(
      new WsRpcClient<typeof fallbackRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: fallbackRegistry,
        requestId: () => "req-fallback",
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      }),
      authorityForBearer(ctx.credentials),
    );

    const pending = client.request("host.syntheticFallback", { label: "x" });
    await flush();
    sockets[0].socket.fireOpen();
    await flush();

    const openFrame = expectOpenFrame(sockets[0].sent[0]);
    expect(openFrame.manifest).toEqual({
      "host.status": { major: 1, minor: 0 },
    });
    expect(openFrame.optionalManifest).toEqual({
      "host.syntheticFallback": {
        major: 1,
        minor: 0,
      },
    });

    sockets[0].socket.fireMessage({
      kind: "openAck",
      manifest: {
        "host.status": { major: 1, minor: 0 },
      },
    });
    await flush();

    const requestFrame = expectRequestFrame(sockets[0].sent[1]);
    expect(requestFrame).toEqual({
      kind: "request",
      requestId: "req-fallback",
      method: "host.status",
      schemaVersion: { major: 1, minor: 0 },
      params: {},
      idempotencyKey: null,
    });
    expect(sockets[0].socket.closed).toBeNull();

    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "req-fallback",
      method: "host.status",
      schemaVersion: { major: 1, minor: 0 },
      result: { ready: true },
      error: null,
    });

    await expect(pending).resolves.toEqual({ summary: "ready" });
    expect(sockets[0].socket.closed).toEqual({ code: 1000, reason: "ok" });
  });

  async function expectUnsupportedAgainstReleasedFloor(
    call: (
      client: BoundWsRpcClient<typeof hostRpcRegistry>,
    ) => Promise<unknown>,
  ): Promise<void> {
    const { manifest: releasedFloorManifest } = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );

    const { factory, sockets } = makeFactory();
    const ctx = makeRequestContext("t");
    const client = new BoundWsRpcClient(
      new WsRpcClient<typeof hostRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => "req-unsupported",
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      }),
      authorityForBearer(ctx.credentials),
    );

    const pending = call(client);
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    sockets[0].socket.fireMessage({
      kind: "openAck",
      manifest: releasedFloorManifest,
    });

    await expect(pending).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof HostRpcError &&
        error.code === "E_HOST_UNSUPPORTED" &&
        error.fatalDetails?.upgradeGuidance?.hostShouldUpgrade === true
      );
    });
    expect(sockets[0].sent.map((frame) => frame.kind)).not.toContain("request");
  }

  it("rejects sandbox setup against the released floor without dispatching", async () => {
    await expectUnsupportedAgainstReleasedFloor((client) =>
      client.request("sandboxSetup.recordTaskStarted", {
        epicId: "epic-1",
        setupEpicId: "setup-epic-1",
        repository: { owner: "traycerai", repo: "traycer" },
      }),
    );
  });

  it("rejects task indicator chats against the released floor without dispatching", async () => {
    await expectUnsupportedAgainstReleasedFloor((client) =>
      client.request("host.notifications.taskIndicatorChats", {
        epicId: "epic-1",
      }),
    );
  });

  // Another owner on another host than the viewer and the serving host, so
  // the answer shows no identity substituted for the parent's own.
  const previewParent = {
    chatId: "bot-a",
    ownerUserId: "user-2",
    originHostId: "host-2",
  };
  const previewRequest = previewArchivedThreadsRequestSchema.parse({
    kind: "first",
    epicId: "epic-1",
    hasDocReplica: false,
    view: null,
    parents: [previewParent],
  });
  const previewRow = {
    kind: "archive-thread-preview",
    chatId: "a-1",
    ownerUserId: "user-2",
    originHostId: "host-2",
    title: "First",
    createdAt: 10,
    updatedAt: 10,
    archived: true,
    archivedAt: 11,
    threadOf: "bot-a",
    chatKind: "thread",
    pendingMove: false,
  };
  const previewAnswer = (row: object) => ({
    kind: "pages",
    epicId: "epic-1",
    hasDocReplica: false,
    viewerUserId: "user-1",
    servingHostId: "host-1",
    previousView: null,
    view: "view-1",
    transition: { kind: "bootstrap" },
    groups: [
      {
        kind: "page",
        parent: previewParent,
        after: null,
        rows: [row],
        next: null,
      },
    ],
  });

  /** Sends the preview over a host that advertises it, answering with `answer`. */
  async function sendAdvertisedPreview(answer: unknown) {
    const { manifest: releasedFloorManifest } = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const { factory, sockets } = makeFactory();
    const ctx = makeRequestContext("t");
    const client = new BoundWsRpcClient(
      new WsRpcClient<typeof hostRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => "req-preview",
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      }),
      authorityForBearer(ctx.credentials),
    );
    const pending = client.request(
      epicPreviewArchivedThreadsV10.method,
      previewRequest,
    );
    await flush();
    sockets[0].socket.fireOpen();
    await flush();
    // The method is optional: the connection manifest stays the released floor.
    sockets[0].socket.fireMessage({
      kind: "openAck",
      manifest: releasedFloorManifest,
      optionalManifest: {
        [epicPreviewArchivedThreadsV10.method]: { major: 1, minor: 0 },
      },
    });
    await flush();
    const requestFrame = expectRequestFrame(sockets[0].sent[1]);
    sockets[0].socket.fireMessage({
      kind: "response",
      requestId: "req-preview",
      method: epicPreviewArchivedThreadsV10.method,
      schemaVersion: { major: 1, minor: 0 },
      result: answer,
      error: null,
    });
    return { pending, requestFrame };
  }

  const previewAuthority = {
    viewerUserId: "user-1",
    servingHostId: "host-1",
    currentView: null,
    requestGeneration: 1,
    currentGeneration: 1,
    knownParents: [previewParent],
    certifiedParents: new Map<string, typeof previewParent>(),
  };

  it("rejects an archived bot preview against the released floor without dispatching", async () => {
    await expectUnsupportedAgainstReleasedFloor((client) =>
      client.request(epicPreviewArchivedBotsV10.method, {
        kind: "first",
        epicId: "epic-1",
        hasDocReplica: false,
        view: null,
      }),
    );
  });

  it("rejects an archived thread preview against the released floor without dispatching", async () => {
    await expectUnsupportedAgainstReleasedFloor((client) =>
      client.request(epicPreviewArchivedThreadsV10.method, previewRequest),
    );
  });

  it("sends an archived thread preview the host advertises, and its answer pairs with the request", async () => {
    const answer = previewAnswer(previewRow);
    const { pending, requestFrame } = await sendAdvertisedPreview(answer);

    expect(requestFrame.method).toBe(epicPreviewArchivedThreadsV10.method);
    expect(requestFrame.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(requestFrame.params).toEqual(previewRequest);
    const result = await pending;
    expect(result).toEqual(answer);
    expect(
      previewArchivedThreadsAnswerForRequest(
        previewRequest,
        result,
        previewAuthority,
      ),
    ).toEqual(answer);
  });

  it("rejects an archived thread preview with an extra row field at the publication boundary", async () => {
    const { pending } = await sendAdvertisedPreview(
      previewAnswer({ ...previewRow, visibility: "task" }),
    );
    const result = await pending;

    expect(
      previewArchivedThreadsAnswerForRequest(
        previewRequest,
        result,
        previewAuthority,
      ),
    ).toBeNull();
  });

  describe("fallback degrade version anchoring", () => {
    const statusSkewV11 = defineRpcContract({
      method: "host.status",
      schemaVersion: { major: 1, minor: 1 } as const,
      requestSchema: z.object({ verbose: z.boolean() }),
      responseSchema: z.object({ ready: z.boolean(), detail: z.string() }),
    });

    const fallbackSkewV10 = defineRpcContract({
      method: "host.syntheticSkewFallback",
      schemaVersion: { major: 1, minor: 0 } as const,
      requestSchema: z.object({ label: z.string() }),
      responseSchema: z.object({
        summary: z.string(),
        detailSeen: z.boolean(),
      }),
    });

    const upgradeStatusV10ToV11 = defineUpgradePath<
      typeof statusV10,
      typeof statusSkewV11
    >({
      from: statusV10.schemaVersion,
      to: statusSkewV11.schemaVersion,
      upgradeRequest: () => ({ verbose: false }),
      upgradeResponse: (response) => ({
        ready: response.ready,
        detail: "upgraded",
      }),
    });

    const fallbackSkewRegistry = defineFloorAwareVersionedRpcRegistry(
      ["host.status"] as const,
      {
        "host.status": {
          1: {
            latestMinor: 1,
            versions: {
              0: { contract: statusV10, upgradeFromPreviousVersion: null },
              1: {
                contract: statusSkewV11,
                upgradeFromPreviousVersion: upgradeStatusV10ToV11,
              },
            },
            downgradePathsFromLatest: {},
          },
        },
        "host.syntheticSkewFallback": {
          degrade: defineFallbackMethodDegrade<
            typeof fallbackSkewV10,
            typeof statusV10,
            "host.status"
          >({
            kind: "fallback",
            to: { method: "host.status", major: 1, minor: 0 },
            adaptRequest: () => ({}),
            adaptResponse: (response) => ({
              summary: response.ready ? "ready" : "not-ready",
              detailSeen: Object.prototype.hasOwnProperty.call(
                response,
                "detail",
              ),
            }),
          }),
          1: {
            latestMinor: 0,
            versions: {
              0: {
                contract: fallbackSkewV10,
                upgradeFromPreviousVersion: null,
              },
            },
            downgradePathsFromLatest: {},
          },
        },
      },
    );

    function makeFallbackSkewClient(options: {
      readonly factory: IWebSocketFactory;
      readonly requestId: string;
    }): BoundWsRpcClient<typeof fallbackSkewRegistry> {
      const ctx = makeRequestContext("t");
      return new BoundWsRpcClient(
        new WsRpcClient<typeof fallbackSkewRegistry>({
          clientIdentity: TEST_CLIENT_IDENTITY,
          registry: fallbackSkewRegistry,
          requestId: () => options.requestId,
          webSocketFactory: options.factory,
          dialTimeoutMs: 1000,
          frameTimeoutMs: 1000,
          hostAttestationWindowMs: 0,
          evidence: NO_TRANSPORT_EVIDENCE,
        }),
        authorityForBearer(ctx.credentials),
      );
    }

    it("anchors fallback at degrade.to when the host has the older target minor", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeFallbackSkewClient({
        factory,
        requestId: "req-fallback-skew-old-host",
      });

      const pending = client.request("host.syntheticSkewFallback", {
        label: "x",
      });
      await flush();
      sockets[0].socket.fireOpen();
      await flush();

      const openFrame = expectOpenFrame(sockets[0].sent[0]);
      expect(openFrame.manifest).toEqual({
        "host.status": { major: 1, minor: 1 },
      });
      expect(openFrame.optionalManifest).toEqual({
        "host.syntheticSkewFallback": {
          major: 1,
          minor: 0,
        },
      });

      sockets[0].socket.fireMessage({
        kind: "openAck",
        manifest: {
          "host.status": { major: 1, minor: 0 },
        },
      });
      await flush();

      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      expect(requestFrame).toEqual({
        kind: "request",
        requestId: "req-fallback-skew-old-host",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        params: {},
        idempotencyKey: null,
      });

      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: "req-fallback-skew-old-host",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        result: { ready: true },
        error: null,
      });

      await expect(pending).resolves.toEqual({
        summary: "ready",
        detailSeen: false,
      });
    });

    it("anchors fallback at degrade.to when the host has the newer floor minor", async () => {
      const { factory, sockets } = makeFactory();
      const client = makeFallbackSkewClient({
        factory,
        requestId: "req-fallback-skew-new-host",
      });

      const pending = client.request("host.syntheticSkewFallback", {
        label: "x",
      });
      await flush();
      sockets[0].socket.fireOpen();
      await flush();

      sockets[0].socket.fireMessage({
        kind: "openAck",
        manifest: {
          "host.status": { major: 1, minor: 1 },
        },
      });
      await flush();

      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      expect(requestFrame).toEqual({
        kind: "request",
        requestId: "req-fallback-skew-new-host",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        params: {},
        idempotencyKey: null,
      });

      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: "req-fallback-skew-new-host",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        result: { ready: true },
        error: null,
      });

      await expect(pending).resolves.toEqual({
        summary: "ready",
        detailSeen: false,
      });
    });
  });

  // ---- Asymmetric per-method version-on-wire ---------------------------- //

  describe("asymmetric per-method version-on-wire", () => {
    const echoReqV10 = defineRpcContract({
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 } as const,
      requestSchema: z.object({ message: z.string() }),
      responseSchema: z.object({ echoed: z.string() }),
    });

    const echoReqV11 = defineRpcContract({
      method: "host.echo",
      schemaVersion: { major: 1, minor: 1 } as const,
      requestSchema: z.object({ message: z.string(), loud: z.boolean() }),
      responseSchema: z.object({ echoed: z.string(), volume: z.number() }),
    });

    const echoReqV20 = defineRpcContract({
      method: "host.echo",
      schemaVersion: { major: 2, minor: 0 } as const,
      requestSchema: z.object({ text: z.string(), shout: z.boolean() }),
      responseSchema: z.object({ reply: z.string(), level: z.number() }),
    });

    const upgradeEchoV10ToV11 = defineUpgradePath<
      typeof echoReqV10,
      typeof echoReqV11
    >({
      from: echoReqV10.schemaVersion,
      to: echoReqV11.schemaVersion,
      upgradeRequest: (request) => ({ message: request.message, loud: false }),
      upgradeResponse: (response) => ({ echoed: response.echoed, volume: 0 }),
    });

    const upgradeEchoV11ToV20 = defineUpgradePath<
      typeof echoReqV11,
      typeof echoReqV20
    >({
      from: echoReqV11.schemaVersion,
      to: echoReqV20.schemaVersion,
      upgradeRequest: (request) => ({
        text: request.message,
        shout: request.loud,
      }),
      upgradeResponse: (response) => ({
        reply: response.echoed,
        level: response.volume,
      }),
    });

    const downgradeEchoV20ToV11 = defineDowngradePath<
      typeof echoReqV20,
      typeof echoReqV11
    >({
      from: echoReqV20.schemaVersion,
      to: echoReqV11.schemaVersion,
      downgradeRequest: (request) => ({
        ok: true,
        value: { message: request.text, loud: request.shout },
      }),
      downgradeResponse: (response) => ({
        ok: true,
        value: { echoed: response.reply, volume: response.level },
      }),
    });

    const registryV1Line = defineVersionedRpcRegistry({
      "host.echo": {
        1: {
          latestMinor: 1,
          versions: {
            0: { contract: echoReqV10, upgradeFromPreviousVersion: null },
            1: {
              contract: echoReqV11,
              upgradeFromPreviousVersion: upgradeEchoV10ToV11,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

    const registryV10Only = defineVersionedRpcRegistry({
      "host.echo": {
        1: {
          latestMinor: 0,
          versions: {
            0: { contract: echoReqV10, upgradeFromPreviousVersion: null },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

    // A same-major minor whose new capability genuinely can't project onto
    // the older schema - the pattern `workspace.prepareFolders` v1.1 uses to
    // fail closed against a v1.0 host instead of silently stripping to a
    // misleading empty request (see the RPC backward-compat decision log).
    const pingReqV10 = defineRpcContract({
      method: "host.ping",
      schemaVersion: { major: 1, minor: 0 } as const,
      requestSchema: z.object({ note: z.string() }),
      responseSchema: z.object({ ok: z.boolean() }),
    });

    const pingReqV11 = defineRpcContract({
      method: "host.ping",
      schemaVersion: { major: 1, minor: 1 } as const,
      requestSchema: z.object({ note: z.string().nullable() }),
      responseSchema: z.object({ ok: z.boolean() }),
    });

    const upgradePingV10ToV11 = defineUpgradePath<
      typeof pingReqV10,
      typeof pingReqV11
    >({
      from: pingReqV10.schemaVersion,
      to: pingReqV11.schemaVersion,
      upgradeRequest: (request) => ({ note: request.note }),
      upgradeResponse: (response) => response,
    });

    const registryPingV1Line = defineVersionedRpcRegistry({
      "host.ping": {
        1: {
          latestMinor: 1,
          versions: {
            0: { contract: pingReqV10, upgradeFromPreviousVersion: null },
            1: {
              contract: pingReqV11,
              upgradeFromPreviousVersion: upgradePingV10ToV11,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

    const registryV2WithBridge = defineVersionedRpcRegistry({
      "host.echo": {
        1: {
          latestMinor: 1,
          versions: {
            0: { contract: echoReqV10, upgradeFromPreviousVersion: null },
            1: {
              contract: echoReqV11,
              upgradeFromPreviousVersion: upgradeEchoV10ToV11,
            },
          },
          downgradePathsFromLatest: {},
        },
        2: {
          latestMinor: 0,
          versions: {
            0: {
              contract: echoReqV20,
              upgradeFromPreviousVersion: upgradeEchoV11ToV20,
            },
          },
          downgradePathsFromLatest: { 1: downgradeEchoV20ToV11 },
        },
      },
    });

    const registryV2NoBridge = defineVersionedRpcRegistry({
      "host.echo": {
        2: {
          latestMinor: 0,
          versions: {
            0: { contract: echoReqV20, upgradeFromPreviousVersion: null },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

    function buildClient<Registry extends VersionedRpcRegistry>(
      registry: Registry,
      options: {
        readonly factory: IWebSocketFactory;
        readonly requestId: string;
      },
    ): BoundWsRpcClient<Registry> {
      const ctx = makeRequestContext("t");
      return new BoundWsRpcClient(
        new WsRpcClient<Registry>({
          clientIdentity: TEST_CLIENT_IDENTITY,
          registry,
          requestId: () => options.requestId,
          webSocketFactory: options.factory,
          dialTimeoutMs: 1000,
          frameTimeoutMs: 1000,
          hostAttestationWindowMs: 0,
          evidence: NO_TRANSPORT_EVIDENCE,
        }),
        authorityForBearer(ctx.credentials),
      );
    }

    it("same major, client newer minor: strips request to older minor and upgrades response", async () => {
      const { factory, sockets } = makeFactory();
      const client = buildClient(registryV1Line, {
        factory,
        requestId: "req-same-newer",
      });

      const pending = client.request("host.echo", {
        message: "hi",
        loud: true,
      });
      await flush();

      sockets[0].socket.fireOpen();
      await flush();

      sockets[0].socket.fireMessage(
        openAckWithOnlyOptionalHostEcho({ major: 1, minor: 0 }),
      );
      await flush();

      expect(sockets[0].sent).toHaveLength(2);
      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      expect(requestFrame.schemaVersion).toEqual({ major: 1, minor: 0 });
      expect(requestFrame.params).toEqual({ message: "hi" });

      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: "req-same-newer",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        result: { echoed: "HI" },
        error: null,
      });

      await expect(pending).resolves.toEqual({ echoed: "HI", volume: 0 });
    });

    it("same major, client newer minor: a request that doesn't project onto the older schema throws DOWNGRADE_UNSUPPORTED without sending the request frame", async () => {
      const { factory, sockets } = makeFactory();
      const client = buildClient(registryPingV1Line, {
        factory,
        requestId: "req-same-newer-no-project",
      });

      const pending = client.request("host.ping", { note: null });
      await flush();

      sockets[0].socket.fireOpen();
      await flush();

      sockets[0].socket.fireMessage({
        kind: "openAck",
        manifest: {},
        optionalManifest: { "host.ping": { major: 1, minor: 0 } },
      });

      await expect(pending).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof HostRpcError &&
          error.code === "DOWNGRADE_UNSUPPORTED" &&
          error.method === "host.ping" &&
          error.requestId === "req-same-newer-no-project" &&
          error.fatalDetails === null
        );
      });

      const kinds = sockets[0].sent.map((frame) => frame.kind);
      expect(kinds).not.toContain("request");
      expect(kinds).not.toContain("fatalError");
    });

    it("same major, client older minor: sends caller canonical unchanged and returns response unchanged", async () => {
      const { factory, sockets } = makeFactory();
      const client = buildClient(registryV10Only, {
        factory,
        requestId: "req-same-older",
      });

      const pending = client.request("host.echo", { message: "hi" });
      await flush();

      sockets[0].socket.fireOpen();
      await flush();

      sockets[0].socket.fireMessage(
        openAckWithOnlyOptionalHostEcho({ major: 1, minor: 1 }),
      );
      await flush();

      expect(sockets[0].sent).toHaveLength(2);
      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      expect(requestFrame.schemaVersion).toEqual({
        major: 1,
        minor: 0,
      });
      expect(requestFrame.params).toEqual({ message: "hi" });

      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: "req-same-older",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        result: { echoed: "HI" },
        error: null,
      });

      await expect(pending).resolves.toEqual({ echoed: "HI" });
    });

    it("cross major, client newer with bridge: downgrades request and upgrades response", async () => {
      const { factory, sockets } = makeFactory();
      const client = buildClient(registryV2WithBridge, {
        factory,
        requestId: "req-cross-bridge",
      });

      const pending = client.request("host.echo", {
        text: "hi",
        shout: true,
      });
      await flush();

      sockets[0].socket.fireOpen();
      await flush();

      sockets[0].socket.fireMessage(
        openAckWithOnlyOptionalHostEcho({ major: 1, minor: 1 }),
      );
      await flush();

      expect(sockets[0].sent).toHaveLength(2);
      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      expect(requestFrame.schemaVersion).toEqual({ major: 1, minor: 1 });
      expect(requestFrame.params).toEqual({ message: "hi", loud: true });

      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: "req-cross-bridge",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 1 },
        result: { echoed: "HI", volume: 9 },
        error: null,
      });

      await expect(pending).resolves.toEqual({ reply: "HI", level: 9 });
    });

    it("cross major, client newer without bridge: throws DOWNGRADE_UNSUPPORTED without sending request or fatalError", async () => {
      const { factory, sockets } = makeFactory();
      const client = buildClient(registryV2NoBridge, {
        factory,
        requestId: "req-cross-no-bridge",
      });

      const pending = client.request("host.echo", {
        text: "hi",
        shout: true,
      });
      await flush();

      sockets[0].socket.fireOpen();
      await flush();

      sockets[0].socket.fireMessage(
        openAckWithOnlyOptionalHostEcho({ major: 1, minor: 1 }),
      );

      await expect(pending).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof HostRpcError &&
          error.code === "DOWNGRADE_UNSUPPORTED" &&
          error.method === "host.echo" &&
          error.requestId === "req-cross-no-bridge" &&
          error.fatalDetails === null
        );
      });

      const kinds = sockets[0].sent.map((frame) => frame.kind);
      expect(kinds).not.toContain("request");
      expect(kinds).not.toContain("fatalError");
    });

    it("cross major, client older: sends caller canonical unchanged and returns response unchanged", async () => {
      const { factory, sockets } = makeFactory();
      const client = buildClient(registryV1Line, {
        factory,
        requestId: "req-cross-older",
      });

      const pending = client.request("host.echo", {
        message: "hi",
        loud: true,
      });
      await flush();

      sockets[0].socket.fireOpen();
      await flush();

      sockets[0].socket.fireMessage(
        openAckWithOnlyOptionalHostEcho({ major: 2, minor: 0 }),
      );
      await flush();

      expect(sockets[0].sent).toHaveLength(2);
      const requestFrame = expectRequestFrame(sockets[0].sent[1]);
      expect(requestFrame.schemaVersion).toEqual({
        major: 1,
        minor: 1,
      });
      expect(requestFrame.params).toEqual({ message: "hi", loud: true });

      sockets[0].socket.fireMessage({
        kind: "response",
        requestId: "req-cross-older",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 1 },
        result: { echoed: "HI", volume: 4 },
        error: null,
      });

      await expect(pending).resolves.toEqual({ echoed: "HI", volume: 4 });
    });

    // Regression coverage for the pre-profiles `providers.list@3.0` crash:
    // fields added mid-line to an old major carry `.catch(...)` tolerances in
    // that line's frozen contract, but they only take effect if the client
    // actually parses the old host's wire payload before upgrading it.
    describe("old-host response parsing on the upgrade path", () => {
      const echoWithTagsV10 = defineRpcContract({
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 } as const,
        requestSchema: z.object({ message: z.string() }),
        // `tags` was added mid-line: old 1.0 host builds omit it entirely and
        // the frozen contract tolerates that with `.catch([])`.
        responseSchema: z.object({
          echoed: z.string(),
          tags: z.array(z.string()).catch([]),
        }),
      });

      const echoWithTagsV20 = defineRpcContract({
        method: "host.echo",
        schemaVersion: { major: 2, minor: 0 } as const,
        requestSchema: z.object({ message: z.string() }),
        responseSchema: z.object({
          echoed: z.string(),
          tags: z.array(z.string()),
        }),
      });

      const upgradeEchoWithTagsV10ToV20 = defineUpgradePath<
        typeof echoWithTagsV10,
        typeof echoWithTagsV20
      >({
        from: echoWithTagsV10.schemaVersion,
        to: echoWithTagsV20.schemaVersion,
        upgradeRequest: (request) => request,
        upgradeResponse: (response) => response,
      });

      const downgradeEchoWithTagsV20ToV10 = defineDowngradePath<
        typeof echoWithTagsV20,
        typeof echoWithTagsV10
      >({
        from: echoWithTagsV20.schemaVersion,
        to: echoWithTagsV10.schemaVersion,
        downgradeRequest: (request) => ({ ok: true, value: request }),
        downgradeResponse: (response) => ({ ok: true, value: response }),
      });

      const registryWithTags = defineVersionedRpcRegistry({
        "host.echo": {
          1: {
            latestMinor: 0,
            versions: {
              0: {
                contract: echoWithTagsV10,
                upgradeFromPreviousVersion: null,
              },
            },
            downgradePathsFromLatest: {},
          },
          2: {
            latestMinor: 0,
            versions: {
              0: {
                contract: echoWithTagsV20,
                upgradeFromPreviousVersion: upgradeEchoWithTagsV10ToV20,
              },
            },
            downgradePathsFromLatest: { 1: downgradeEchoWithTagsV20ToV10 },
          },
        },
      });

      it("applies the older contract's catch-tolerances to an old host's response before upgrading", async () => {
        const { factory, sockets } = makeFactory();
        const client = buildClient(registryWithTags, {
          factory,
          requestId: "req-old-host-catch",
        });

        const pending = client.request("host.echo", { message: "hi" });
        await flush();

        sockets[0].socket.fireOpen();
        await flush();

        sockets[0].socket.fireMessage(
          openAckWithOnlyOptionalHostEcho({ major: 1, minor: 0 }),
        );
        await flush();

        sockets[0].socket.fireMessage({
          kind: "response",
          requestId: "req-old-host-catch",
          method: "host.echo",
          schemaVersion: { major: 1, minor: 0 },
          // Old 1.0 host build from before `tags` existed - no `tags` key on
          // the wire. The identity 1.0→2.0 upgrade must still hand the caller
          // a response matching the 2.0 contract (`tags: []`).
          result: { echoed: "HI" },
          error: null,
        });

        await expect(pending).resolves.toEqual({ echoed: "HI", tags: [] });
      });

      it("rejects with RPC_ERROR when an old host's response fails its own contract", async () => {
        const { factory, sockets } = makeFactory();
        const client = buildClient(registryWithTags, {
          factory,
          requestId: "req-old-host-invalid",
        });

        const pending = client.request("host.echo", { message: "hi" });
        await flush();

        sockets[0].socket.fireOpen();
        await flush();

        sockets[0].socket.fireMessage(
          openAckWithOnlyOptionalHostEcho({ major: 1, minor: 0 }),
        );
        await flush();

        sockets[0].socket.fireMessage({
          kind: "response",
          requestId: "req-old-host-invalid",
          method: "host.echo",
          schemaVersion: { major: 1, minor: 0 },
          result: { echoed: 42 },
          error: null,
        });

        await expect(pending).rejects.toSatisfy((error: unknown) => {
          return (
            error instanceof HostRpcError &&
            error.code === "RPC_ERROR" &&
            error.method === "host.echo" &&
            error.message ===
              "Failed to upgrade response from 1.0 to 2.0: response does not match the 1.0 response schema"
          );
        });
      });
    });
  });
});

describe("WsRpcClient dispatch provenance of a failure after the request was sent", () => {
  // Client on 1.1 against a host on 1.0, so a response is parsed as 1.0
  // before it is upgraded and a mistyped result fails decoding.
  const echoV10Contract = defineRpcContract({
    method: "host.echo",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({ message: z.string() }),
    responseSchema: z.object({ echoed: z.string() }),
  });
  const echoV11Contract = defineRpcContract({
    method: "host.echo",
    schemaVersion: { major: 1, minor: 1 } as const,
    requestSchema: z.object({ message: z.string() }),
    responseSchema: z.object({ echoed: z.string(), volume: z.number() }),
  });
  const upgradeEcho = defineUpgradePath<
    typeof echoV10Contract,
    typeof echoV11Contract
  >({
    from: echoV10Contract.schemaVersion,
    to: echoV11Contract.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: (response) => ({ echoed: response.echoed, volume: 0 }),
  });
  const registry = defineVersionedRpcRegistry({
    "host.echo": {
      1: {
        latestMinor: 1,
        versions: {
          0: { contract: echoV10Contract, upgradeFromPreviousVersion: null },
          1: {
            contract: echoV11Contract,
            upgradeFromPreviousVersion: upgradeEcho,
          },
        },
        downgradePathsFromLatest: {},
      },
    },
  });

  const REQUEST_ID = "req-provenance";
  const fatalWith = (code: string, retryable: boolean): HostFrame => ({
    kind: "fatalError",
    details: {
      code,
      reason: `host said ${code}`,
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable,
    },
  });
  const responseFrame = (overrides: {
    readonly requestId: string;
    readonly method: string;
    readonly result: object | null;
    readonly error: { readonly code: string; readonly message: string } | null;
  }): HostFrame => ({
    kind: "response",
    schemaVersion: { major: 1, minor: 0 },
    ...overrides,
  });

  const rows: ReadonlyArray<{
    readonly name: string;
    readonly deliver: (socket: StubWebSocket) => void;
    readonly mayHaveReached: boolean;
  }> = [
    {
      name: "a response payload that fails decoding",
      deliver: (socket) =>
        socket.fireMessage(
          responseFrame({
            requestId: REQUEST_ID,
            method: "host.echo",
            result: { echoed: 7 },
            error: null,
          }),
        ),
      mayHaveReached: true,
    },
    {
      name: "the host's own error envelope",
      deliver: (socket) =>
        socket.fireMessage(
          responseFrame({
            requestId: REQUEST_ID,
            method: "host.echo",
            result: null,
            error: { code: "FORBIDDEN", message: "not allowed" },
          }),
        ),
      mayHaveReached: false,
    },
    {
      name: "a host fatalError after the request",
      deliver: (socket) => socket.fireMessage(fatalWith("INCOMPATIBLE", false)),
      mayHaveReached: true,
    },
    {
      name: "the host's post-open timeout attestation",
      deliver: (socket) =>
        socket.fireMessage(fatalWith("RPC_REQUEST_TIMEOUT", true)),
      mayHaveReached: false,
    },
    {
      name: "a malformed frame after the request",
      deliver: (socket) => socket.fireRawMessage("{ not json"),
      mayHaveReached: true,
    },
    {
      name: "an unexpected frame kind",
      deliver: (socket) =>
        socket.fireMessage(
          openAckWithOnlyOptionalHostEcho({ major: 1, minor: 0 }),
        ),
      mayHaveReached: true,
    },
    {
      name: "a response for another request",
      deliver: (socket) =>
        socket.fireMessage(
          responseFrame({
            requestId: "someone-else",
            method: "host.echo",
            result: { echoed: "x" },
            error: null,
          }),
        ),
      mayHaveReached: true,
    },
    {
      name: "a response for another method",
      deliver: (socket) =>
        socket.fireMessage(
          responseFrame({
            requestId: REQUEST_ID,
            method: "host.other",
            result: { echoed: "x" },
            error: null,
          }),
        ),
      mayHaveReached: true,
    },
  ];

  it.each(rows)(
    "$name reads mayHaveReachedHost=$mayHaveReached",
    async (row) => {
      const { factory, sockets } = makeFactory();
      const client = new BoundWsRpcClient(
        new WsRpcClient<typeof registry>({
          clientIdentity: TEST_CLIENT_IDENTITY,
          registry,
          requestId: () => REQUEST_ID,
          webSocketFactory: factory,
          dialTimeoutMs: 1000,
          frameTimeoutMs: 1000,
          hostAttestationWindowMs: 0,
          evidence: NO_TRANSPORT_EVIDENCE,
        }),
        authorityForToken("t"),
      );

      const pending = client.request("host.echo", { message: "hi" });
      await flush();
      sockets[0].socket.fireOpen();
      await flush();
      sockets[0].socket.fireMessage(
        openAckWithOnlyOptionalHostEcho({ major: 1, minor: 0 }),
      );
      await flush();
      expectRequestFrame(sockets[0].sent[1]);

      row.deliver(sockets[0].socket);
      const error: unknown = await pending.then(
        () => null,
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(HostRpcError);
      expect(mayHaveReachedHost(error)).toBe(row.mayHaveReached);
    },
  );
});

describe("WsRpcClient update-restart refusal provenance", () => {
  const updateRestartFatal: HostFrame = {
    kind: "fatalError",
    details: {
      code: "HOST_RESTARTING",
      reason: "host is restarting for an update",
      retryable: true,
      restartIntent: {
        tombstoneId: "restart-update-1",
        expiresAt: null,
        cause: "update",
      },
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };

  it.each(["update", undefined] as const)(
    "marks the retryable OPEN refusal only for update cause %s",
    async (cause) => {
      const { factory, sockets } = makeFactory();
      const client = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => "req-update-open-refusal",
        webSocketFactory: factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });

      const pending = client.request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authorityForToken("token-abc"),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await flush();
      const opened = sockets[0];
      if (opened === undefined) throw new Error("expected the OPEN socket");
      opened.socket.fireOpen();
      await flush();
      opened.socket.fireMessage({
        kind: "fatalError",
        details: {
          ...updateRestartFatal.details,
          restartIntent: {
            tombstoneId: "restart-update-1",
            expiresAt: null,
            cause,
          },
        },
      });

      const error: unknown = await pending.then(
        () => null,
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(RetryableTransportError);
      expect(wasUpdateRestartRefusedBeforeEntry(error)).toBe(
        cause === "update",
      );
      expect(mayHaveReachedHost(error)).toBe(false);
      expect(opened.sent).toHaveLength(1);
      expect(opened.sent[0]?.kind).toBe("open");
    },
  );

  it("leaves a credential refusal unmarked even when it carries update intent", async () => {
    const { factory, sockets } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-credential-update-intent",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });

    const pending = client.request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: null,
        authority: authorityForToken("token-abc"),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await flush();
    const opened = sockets[0];
    if (opened === undefined) throw new Error("expected the OPEN socket");
    opened.socket.fireOpen();
    await flush();
    opened.socket.fireMessage({
      kind: "fatalError",
      details: {
        code: "HOST_RESTARTING",
        reason: "host is restarting for an update",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
        restartIntent: {
          tombstoneId: "restart-update-1",
          expiresAt: null,
          cause: "update",
        },
        doorReason: "token_expired",
      },
    });

    const error: unknown = await pending.then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(RetryableTransportError);
    expect(wasUpdateRestartRefusedBeforeEntry(error)).toBe(false);
    expect(mayHaveReachedHost(error)).toBe(false);
    expect(opened.sent).toHaveLength(1);
    expect(opened.sent[0]?.kind).toBe("open");
  });

  it("drops a typed update refusal from a replaced process before the successor fails to open", async () => {
    const { factory, sockets, nextSocket } = makeFactory();
    const releasedHosts = createReleasedHostMemory();
    const authority = authorityForToken("token-abc");
    const { hostId } = authority.endpoint;
    releasedHosts.observeInstance(hostId, "100");
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-replaced-update-open",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
      releasedHosts,
    });
    const firstDialed = nextSocket();
    const result = client
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    await firstDialed;
    const previous = await socketAfter(sockets, 0);
    await openRecordedSocket(previous);

    releasedHosts.observeInstance(hostId, "200");
    const nextDialed = nextSocket();
    previous.socket.fireMessage(updateRestartFatal);
    await nextDialed;
    const successor = await socketAfter(sockets, 1);
    successor.socket.fireClose(1006, "replacement disappeared", false);

    const failure = await result;
    expect(failure).toBeInstanceOf(RetryableTransportError);
    expect(failure).toMatchObject({
      message: expect.stringContaining("replacement disappeared"),
      fatalDetails: null,
    });
    expect(wasUpdateRestartRefusedBeforeEntry(failure)).toBe(false);
    expect(previous.sent.map(({ kind }) => kind)).toEqual(["open"]);
    expect(successor.sent).toEqual([]);
  });
});

function correlatedResponse(
  request: ClientRequestFrame,
  result: unknown | null,
  error: HostResponseFrame["error"],
): HostResponseFrame {
  return {
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result,
    error,
  };
}

async function openEchoRequest(
  recorded: RecordedSocket,
  ackCapabilities: readonly string[],
): Promise<{
  readonly open: ClientOpenFrame;
  readonly request: ClientRequestFrame;
}> {
  const openSent = recorded.socket.nextSend();
  recorded.socket.fireOpen();
  await openSent;
  const open = expectOpenFrame(recorded.sent[0]);
  const requestSent = recorded.socket.nextSend();
  recorded.socket.fireMessage(
    openAckWithOptionalHostEchoAndCapabilities(
      { major: 1, minor: 0 },
      ackCapabilities,
    ),
  );
  await requestSent;
  const request = expectRequestFrame(recorded.sent[1]);
  return { open, request };
}

describe("WsRpcClient profile refusal codes capability", () => {
  it("lists profile.refusalCodes/1 on the persistent OPEN and on the one-shot OPEN after a legacy peer", async () => {
    const { factory, sockets, nextSocket } = makeFactory();
    let requestNumber = 0;
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => `req-profile-codes-${(requestNumber += 1)}`,
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const authority = authorityForToken("token-abc");
    const echo = (message: string) =>
      client.request(
        "host.echo",
        { message },
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );

    const firstReady = nextSocket();
    const first = echo("persistent");
    await firstReady;
    const firstSocket = sockets[0];
    if (firstSocket === undefined) throw new Error("expected the first socket");
    // A peer that does not grant a persistent session, so the next request
    // dials a one-shot OPEN.
    const firstOpen = await openEchoRequest(firstSocket, []);
    expect(firstOpen.open.capabilities).toContain(
      UNARY_CAPABILITY_PERSISTENT_SESSION,
    );
    expect(firstOpen.open.capabilities).toContain(
      CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1,
    );
    firstSocket.socket.fireMessage(
      correlatedResponse(firstOpen.request, { echoed: "PERSISTENT" }, null),
    );
    await first;

    const secondReady = nextSocket();
    const second = echo("one-shot");
    await secondReady;
    const secondSocket = sockets[1];
    if (secondSocket === undefined)
      throw new Error("expected the one-shot socket");
    const secondOpen = await openEchoRequest(secondSocket, []);
    expect(secondOpen.open.capabilities).not.toContain(
      UNARY_CAPABILITY_PERSISTENT_SESSION,
    );
    expect(secondOpen.open.capabilities).toContain(
      CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1,
    );
    secondSocket.socket.fireMessage(
      correlatedResponse(secondOpen.request, { echoed: "ONE-SHOT" }, null),
    );
    await second;
  });
});

describe("WsRpcClient local shutdown response refusals", () => {
  it.each([
    { label: "persistent", persistent: true },
    { label: "one-shot", persistent: false },
  ])(
    "offers shutdown refusal on a $label OPEN and classifies its response",
    async (mode) => {
      const { factory, sockets, nextSocket } = makeFactory();
      let requestNumber = 0;
      const client = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => `req-shutdown-${(requestNumber += 1)}`,
        webSocketFactory: factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const authority = authorityForToken("token-abc");

      let refusalSocket: RecordedSocket;
      let refusalRequest: ClientRequestFrame;
      let refusalOpen: ClientOpenFrame;
      if (mode.persistent) {
        const socketReady = nextSocket();
        const result = client
          .request(
            "host.echo",
            { message: "hi" },
            {
              idempotencyKey: null,
              authority,
              replayMustBeKeyed: false,
              requiredHostMethodVersion: null,
            },
          )
          .then(
            () => null,
            (error: unknown) => error,
          );
        await socketReady;
        refusalSocket = sockets[0];
        if (refusalSocket === undefined) throw new Error("expected the socket");
        const opened = await openEchoRequest(refusalSocket, [
          UNARY_CAPABILITY_PERSISTENT_SESSION,
        ]);
        refusalOpen = opened.open;
        refusalRequest = opened.request;
        refusalSocket.socket.fireMessage(
          correlatedResponse(refusalRequest, null, {
            code: "HOST_RESTARTING",
            message: "Host is restarting for an update",
            retryable: true,
            restartIntent: {
              tombstoneId: "persistent-update-stop",
              expiresAt: null,
              cause: "update",
            },
          }),
        );
        const error = await result;
        expect(error).toBeInstanceOf(RetryableTransportError);
        expect(localShutdownRefusalSource(error)).toBe("response");
        expect(wasUpdateRestartRefusedBeforeEntry(error)).toBe(true);
        expect(mayHaveReachedHost(error)).toBe(false);
      } else {
        const firstReady = nextSocket();
        const first = client.request(
          "host.echo",
          { message: "prime the legacy peer" },
          {
            idempotencyKey: null,
            authority,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
          },
        );
        await firstReady;
        const firstSocket = sockets[0];
        if (firstSocket === undefined)
          throw new Error("expected the first socket");
        const firstOpen = await openEchoRequest(firstSocket, []);
        expect(firstOpen.open.capabilities).toContain(
          UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
        );
        firstSocket.socket.fireMessage(
          correlatedResponse(
            firstOpen.request,
            { echoed: "PRIME THE LEGACY PEER" },
            null,
          ),
        );
        await expect(first).resolves.toEqual({
          echoed: "PRIME THE LEGACY PEER",
        });

        const secondReady = nextSocket();
        const result = client
          .request(
            "host.echo",
            { message: "hi" },
            {
              idempotencyKey: null,
              authority,
              replayMustBeKeyed: false,
              requiredHostMethodVersion: null,
            },
          )
          .then(
            () => null,
            (error: unknown) => error,
          );
        await secondReady;
        refusalSocket = sockets[1];
        if (refusalSocket === undefined)
          throw new Error("expected the one-shot socket");
        const opened = await openEchoRequest(refusalSocket, []);
        refusalOpen = opened.open;
        refusalRequest = opened.request;
        refusalSocket.socket.fireMessage(
          correlatedResponse(refusalRequest, null, {
            code: "HOST_RESTARTING",
            message: "Host is restarting for an update",
            retryable: true,
            restartIntent: {
              tombstoneId: "one-shot-update-stop",
              expiresAt: null,
              cause: "update",
            },
          }),
        );
        const error = await result;
        expect(error).toBeInstanceOf(RetryableTransportError);
        expect(localShutdownRefusalSource(error)).toBe("response");
        expect(wasUpdateRestartRefusedBeforeEntry(error)).toBe(true);
        expect(mayHaveReachedHost(error)).toBe(false);
      }

      expect(refusalOpen.capabilities).toContain(
        UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
      );
      expect(refusalOpen.capabilities).toContain(
        mode.persistent
          ? UNARY_CAPABILITY_PERSISTENT_SESSION
          : UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
      );
      if (!mode.persistent) {
        expect(refusalOpen.capabilities).not.toContain(
          UNARY_CAPABILITY_PERSISTENT_SESSION,
        );
      }
      expect(refusalSocket.sent.map(({ kind }) => kind)).toEqual([
        "open",
        "request",
      ]);
      expect(refusalRequest.method).toBe("host.echo");
    },
  );

  it.each([
    {
      label: "response arrives while A is current",
      replaceBeforeResponse: false,
      hasReceipt: true,
    },
    {
      label: "B is published before A's response arrives",
      replaceBeforeResponse: true,
      hasReceipt: false,
    },
  ])(
    "keeps the refusal scoped to the process that answered: $label",
    async (order) => {
      const { factory, sockets, nextSocket } = makeFactory();
      let requestNumber = 0;
      const authority = authorityForToken("token-abc");
      const hostId = authority.endpoint.hostId;
      const releasedHosts = createReleasedHostMemory();
      releasedHosts.observeInstance(hostId, "process-a");
      const client = new WsRpcClient<typeof testRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: testRegistry,
        requestId: () => `req-host-order-${(requestNumber += 1)}`,
        webSocketFactory: factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
        releasedHosts,
      });

      const firstDial = nextSocket();
      const firstAttempt = client
        .request(
          "host.echo",
          { message: "the update pick" },
          {
            idempotencyKey: null,
            authority,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
          },
        )
        .then(
          () => null,
          (error: unknown) => error,
        );
      await firstDial;
      const predecessor = sockets[0];
      if (predecessor === undefined)
        throw new Error("expected process A's socket");
      const opened = await openEchoRequest(predecessor, [
        UNARY_CAPABILITY_PERSISTENT_SESSION,
      ]);
      const refusal = correlatedResponse(opened.request, null, {
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: true,
        restartIntent: {
          tombstoneId: "process-order-update",
          expiresAt: null,
          cause: "update",
        },
      });

      if (order.replaceBeforeResponse) {
        releasedHosts.observeInstance(hostId, "process-b");
      }
      predecessor.socket.fireMessage(refusal);
      if (!order.replaceBeforeResponse) {
        releasedHosts.observeInstance(hostId, "process-b");
      }

      const firstOutcome = await firstAttempt;
      if (order.hasReceipt) {
        expect(firstOutcome).toBeInstanceOf(RetryableTransportError);
        expect(localShutdownRefusalSource(firstOutcome)).toBe("response");
        expect(wasUpdateRestartRefusedBeforeEntry(firstOutcome)).toBe(true);
        expect(mayHaveReachedHost(firstOutcome)).toBe(false);
      } else {
        expect(firstOutcome).toBeInstanceOf(HostTransportFailureError);
        expect(localShutdownRefusalSource(firstOutcome)).toBeNull();
        expect(wasUpdateRestartRefusedBeforeEntry(firstOutcome)).toBe(false);
        expect(mayHaveReachedHost(firstOutcome)).toBe(true);
      }
      expect(sockets).toHaveLength(1);
      expect(predecessor.sent.map(({ kind }) => kind)).toEqual([
        "open",
        "request",
      ]);

      const successorDial = nextSocket();
      const successorStatus = client.request(
        "host.status",
        {},
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      );
      await successorDial;
      const successor = sockets[1];
      if (successor === undefined)
        throw new Error("expected process B's socket");
      const successorOpenSent = successor.socket.nextSend();
      successor.socket.fireOpen();
      await successorOpenSent;
      const successorRequestSent = successor.socket.nextSend();
      successor.socket.fireMessage(
        openAckWithOptionalHostEchoAndCapabilities({ major: 1, minor: 0 }, [
          UNARY_CAPABILITY_PERSISTENT_SESSION,
        ]),
      );
      await successorRequestSent;
      const status = expectRequestFrame(successor.sent[1]);
      expect(status.method).toBe("host.status");
      successor.socket.fireMessage({
        kind: "response",
        requestId: status.requestId,
        method: status.method,
        schemaVersion: status.schemaVersion,
        result: { ready: true },
        error: null,
      });
      await expect(successorStatus).resolves.toEqual({ ready: true });
      expect(successor.sent.map(({ kind }) => kind)).toEqual([
        "open",
        "request",
      ]);
      expect(
        successor.sent.filter((frame) => frame.kind === "request"),
      ).toHaveLength(1);
    },
  );

  it("ignores an update response for another request and refuses a mismatched method as an ordinary written failure", async () => {
    const { factory, sockets, nextSocket } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-correlated-shutdown-response",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const authority = authorityForToken("token-abc");
    const dialed = nextSocket();
    const outcome = client
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    await dialed;
    const recorded = sockets[0];
    if (recorded === undefined) throw new Error("expected the socket");
    const opened = await openEchoRequest(recorded, [
      UNARY_CAPABILITY_PERSISTENT_SESSION,
    ]);
    recorded.socket.fireMessage({
      ...correlatedResponse(opened.request, null, {
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: true,
        restartIntent: {
          tombstoneId: "wrong-request-update",
          expiresAt: null,
          cause: "update",
        },
      }),
      requestId: "different-request",
    });
    recorded.socket.fireMessage({
      ...correlatedResponse(opened.request, null, {
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: true,
        restartIntent: {
          tombstoneId: "wrong-method-update",
          expiresAt: null,
          cause: "update",
        },
      }),
      method: "host.status",
    });
    const error = await outcome;
    expect(error).toBeInstanceOf(HostRpcError);
    expect(error).not.toBeInstanceOf(RetryableTransportError);
    expect(localShutdownRefusalSource(error)).toBeNull();
    expect(wasUpdateRestartRefusedBeforeEntry(error)).toBe(false);
    expect(mayHaveReachedHost(error)).toBe(true);
  });

  it.each([
    {
      label: "restart without an update cause",
      error: {
        code: "HOST_RESTARTING",
        message: "Host is restarting",
        retryable: true,
        restartIntent: {
          tombstoneId: "plain-restart-response",
          expiresAt: null,
        },
      },
      source: "response",
      marked: false,
    },
    {
      label: "shutdown even with an update cause",
      error: {
        code: "HOST_SHUTTING_DOWN",
        message: "Host is shutting down",
        retryable: true,
        restartIntent: {
          tombstoneId: "shutdown-with-update-cause",
          expiresAt: null,
          cause: "update",
        },
      },
      source: "response",
      marked: false,
    },
    {
      label: "a credential door refusal carrying update intent",
      error: {
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: true,
        doorReason: "token_expired",
        restartIntent: {
          tombstoneId: "credential-with-update-cause",
          expiresAt: null,
          cause: "update",
        },
      },
      source: null,
      marked: false,
    },
    {
      label: "a non-retryable restart response carrying update intent",
      error: {
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: false,
        restartIntent: {
          tombstoneId: "non-retryable-update",
          expiresAt: null,
          cause: "update",
        },
      },
      source: null,
      marked: false,
    },
    {
      label: "a restart error paired with a non-null result",
      result: { echoed: "not a refusal" },
      error: {
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: true,
        restartIntent: {
          tombstoneId: "update-with-result",
          expiresAt: null,
          cause: "update",
        },
      },
      source: null,
      marked: false,
    },
  ] as const)("does not over-classify $label", async (row) => {
    const { factory, sockets, nextSocket } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-shutdown-control",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const authority = authorityForToken("token-abc");
    const dialed = nextSocket();
    const outcome = client
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    await dialed;
    const recorded = sockets[0];
    if (recorded === undefined) throw new Error("expected the socket");
    const opened = await openEchoRequest(recorded, [
      UNARY_CAPABILITY_PERSISTENT_SESSION,
    ]);
    recorded.socket.fireMessage(
      correlatedResponse(opened.request, row.result ?? null, row.error),
    );
    const error = await outcome;

    expect(error).toBeInstanceOf(HostRpcError);
    expect(error instanceof RetryableTransportError).toBe(row.error.retryable);
    expect(localShutdownRefusalSource(error)).toBe(row.source);
    expect(wasUpdateRestartRefusedBeforeEntry(error)).toBe(row.marked);
    expect(mayHaveReachedHost(error)).toBe(false);
  });

  it("ignores a correlated update refusal with the wrong request id", async () => {
    const { factory, sockets, nextSocket } = makeFactory();
    const client = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "req-wrong-id-is-ignored",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const authority = authorityForToken("token-abc");
    const dialed = nextSocket();
    const pending = client.request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: null,
        authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );
    await dialed;
    const recorded = sockets[0];
    if (recorded === undefined) throw new Error("expected the socket");
    const opened = await openEchoRequest(recorded, [
      UNARY_CAPABILITY_PERSISTENT_SESSION,
    ]);
    recorded.socket.fireMessage({
      ...correlatedResponse(opened.request, null, {
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: true,
        restartIntent: {
          tombstoneId: "not-the-pending-request",
          expiresAt: null,
          cause: "update",
        },
      }),
      requestId: "another-request",
    });
    recorded.socket.fireMessage(
      correlatedResponse(opened.request, { echoed: "HI" }, null),
    );

    await expect(pending).resolves.toEqual({ echoed: "HI" });
    expect(recorded.sent.map(({ kind }) => kind)).toEqual(["open", "request"]);
  });
});

describe("WsRpcClient negotiated-manifest publication", () => {
  // The registry is module-level state shared by every consumer, so a stale
  // entry from another suite would make these assertions meaningless.
  beforeEach(() => {
    resetNegotiatedManifests();
  });
  afterEach(() => {
    resetNegotiatedManifests();
  });

  /**
   * The LOCAL half of the capability gate, which had no pin of its own.
   *
   * `useHostSupportsMethod` fails closed: with nothing recorded it answers
   * `null` ("not known"), and every UI gate built on it treats that as "keep
   * trying the RPC". So deleting this publication does not break a gate
   * loudly - it silently downgrades every local host to "unknown forever",
   * and each consumer then attempts methods an old host does not have instead
   * of taking its documented fallback. The remote transport is pinned in
   * `remote/__tests__/remote-session.test.ts`; this is its local twin.
   */
  it("publishes the MERGED floor + optional manifest for the dialled host", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-1",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    expect(getNegotiatedHostMethods(mockLocalHostEntry.hostId)).toBeNull();

    const pending = client.request("host.echo", { message: "hi" });
    await flush();
    const stub = sockets[0].socket;
    stub.fireOpen();
    await flush();
    stub.fireMessage(openAckWithOptionalHostEcho({ major: 1, minor: 0 }));
    await flush();

    // `host.status` is floor, `host.echo` is optional: the gate needs BOTH, so
    // publishing only one manifest would hide half the host's surface.
    const methods = getNegotiatedHostMethods(mockLocalHostEntry.hostId);
    expect(methods).not.toBeNull();
    expect([...(methods ?? [])].sort()).toEqual(["host.echo", "host.status"]);

    stub.fireMessage({
      kind: "response",
      requestId: "req-1",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "HI" },
      error: null,
    });
    await expect(pending).resolves.toEqual({ echoed: "HI" });
  });

  /**
   * An older host still advertises methods this client no longer knows
   * (the removed chat-memory pair). They are no capability this client can
   * name, so the handshake takes them as data: no refusal, and the methods
   * the client does know still answer.
   */
  it("connects to an older host that advertises methods this client no longer has, and still serves the known ones", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-1",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const pending = client.request("host.echo", { message: "hi" });
    await flush();
    const stub = sockets[0].socket;
    stub.fireOpen();
    await flush();
    stub.fireMessage({
      kind: "openAck",
      manifest: { "host.status": { major: 1, minor: 0 } },
      optionalManifest: {
        "host.echo": { major: 1, minor: 0 },
        "epic.getChatMemory": { major: 1, minor: 0 },
        "epic.setChatMemory": { major: 1, minor: 0 },
      },
    });
    await flush();
    stub.fireMessage({
      kind: "response",
      requestId: "req-1",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "HI" },
      error: null,
    });

    await expect(pending).resolves.toEqual({ echoed: "HI" });
    expect(sockets[0].sent.map(({ kind }) => kind)).toEqual([
      "open",
      "request",
    ]);
  });

  /**
   * The refresh leg. A host upgraded in place keeps its id and re-handshakes
   * on the next unary call, so a LATER ack must overwrite the earlier record -
   * otherwise a capability answer taken once would outlive the host that gave
   * it, and a gate that latched "absent" could never recover.
   */
  it("overwrites an earlier record when the same host re-handshakes", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-1",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    const first = client.request("host.status", {});
    await flush();
    const firstStub = sockets[0].socket;
    firstStub.fireOpen();
    await flush();
    // An OLD host: floor only, no optional surface at all.
    firstStub.fireMessage({
      kind: "openAck",
      manifest: { "host.status": { major: 1, minor: 0 } },
      optionalManifest: {},
    });
    await flush();
    firstStub.fireMessage({
      kind: "response",
      requestId: "req-1",
      method: "host.status",
      schemaVersion: { major: 1, minor: 0 },
      result: { ok: true },
      error: null,
    });
    await first;

    expect([
      ...(getNegotiatedHostMethods(mockLocalHostEntry.hostId) ?? []),
    ]).toEqual(["host.status"]);

    // The host updates under the same id; the next call re-dials and re-acks.
    const second = client.request("host.echo", { message: "hi" });
    await flush();
    const secondStub = sockets[1].socket;
    secondStub.fireOpen();
    await flush();
    secondStub.fireMessage(openAckWithOptionalHostEcho({ major: 1, minor: 0 }));
    await flush();
    secondStub.fireMessage({
      kind: "response",
      requestId: "req-1",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "HI" },
      error: null,
    });
    await second;

    expect(
      [...(getNegotiatedHostMethods(mockLocalHostEntry.hostId) ?? [])].sort(),
    ).toEqual(["host.echo", "host.status"]);
  });

  /**
   * The version half of the same publish. A2/critique finding 5: a V12
   * request to a V11 host Zod-strips `sourceOwnerUserId` silently, so a
   * caller needs the EXACT negotiated `{major, minor}` per method, not just
   * presence, to gate on same-major feature support.
   */
  it("records the exact negotiated version from the openAck manifest", async () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient({
      factory,
      authToken: "token-abc",
      requestId: "req-1",
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: undefined,
    });

    expect(
      getNegotiatedHostMethodVersion(mockLocalHostEntry.hostId, "host.echo"),
    ).toBeNull();

    const pending = client.request("host.echo", { message: "hi" });
    await flush();
    const stub = sockets[0].socket;
    stub.fireOpen();
    await flush();
    stub.fireMessage(openAckWithOptionalHostEcho({ major: 2, minor: 3 }));
    await flush();

    expect(
      getNegotiatedHostMethodVersion(mockLocalHostEntry.hostId, "host.echo"),
    ).toEqual({ major: 2, minor: 3 });
    expect(
      getNegotiatedHostMethodVersion(mockLocalHostEntry.hostId, "host.status"),
    ).toEqual({ major: 1, minor: 0 });

    stub.fireMessage({
      kind: "response",
      requestId: "req-1",
      method: "host.echo",
      schemaVersion: { major: 1, minor: 0 },
      result: { echoed: "HI" },
      error: null,
    });
    await expect(pending).resolves.toEqual({ echoed: "HI" });
  });
});

it.each([
  [false, false],
  [true, false],
  [true, true],
])(
  "returns to a departed local computer; second identified channel: %s, managed stop: %s",
  async (withStream, managedStop) => {
    const hostId = mockLocalHostEntry.hostId;
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: hostId,
        hosts: [{ hostId, kind: "local", teamOwned: false, route: "relay" }],
      },
      initialIdentityKey: "local-rpc-return",
      localHostEnsure: {
        ensureReady: () =>
          managedStop
            ? new Promise<{ ok: true }>(() => undefined)
            : Promise.resolve({ ok: true }),
      },
      poolConfigured: true,
      clock,
    });
    const authorityClient = createInProcessSelectionAuthorityClient(
      authority.engine,
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client: authorityClient,
      now: clock.now,
      log: silentAuthorityLog,
    });
    await kernel.start();
    kernel.sessionEstablished(POOL_HOST_ID, "pool", "pool-direct", undefined);
    const { factory, sockets } = makeFactory();
    const rpc = new WsRpcClient<typeof testRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: testRegistry,
      requestId: () => "local-rpc-return",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: kernel,
    });
    const firstAbort = new AbortController();
    const secondAbort = new AbortController();
    const first = rpc
      .request(
        "host.echo",
        { message: "hello" },
        {
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
          authority: {
            ...authorityForToken("token"),
            abortSignal: firstAbort.signal,
          },
        },
      )
      .catch(() => null);
    try {
      await flush();
      expect(sockets).toHaveLength(1);
      sockets[0].socket.fireOpen();
      await flush();
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId,
      });
      sockets[0].socket.fireClose(1006, "lost", false);
      firstAbort.abort();
      await first;
      clock.advance(90_000);
      for (let n = 0; n < CONFIRMED_DEATH_REFUSAL_STREAK; n += 1)
        kernel.reportDialRefusal(hostId, `refusal-${n}`, "local-ws");
      if (managedStop) kernel.reportFinalStop(hostId, "old-instance");
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      const second = rpc
        .request(
          "host.echo",
          { message: "hello" },
          {
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
            idempotencyKey: null,
            authority: {
              ...authorityForToken("token"),
              abortSignal: secondAbort.signal,
            },
          },
        )
        .catch(() => null);
      await flush();
      expect(sockets).toHaveLength(2);
      sockets[1].socket.fireOpen();
      await flush();
      clock.advance(10_000);
      if (managedStop) {
        expect(authority.engine.snapshot().leases[0]?.status).toBe("dead");
      }
      if (withStream)
        kernel.sessionEstablished(
          hostId,
          "identified-stream",
          "local-ws",
          "instance-new",
        );
      clock.advance(RETURN_TO_TARGET_STABILITY_MS - (managedStop ? 1 : 10_001));
      expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      clock.advance(1);
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId,
      });
      secondAbort.abort();
      await second;
    } finally {
      firstAbort.abort();
      secondAbort.abort();
      kernel.dispose();
      authority.dispose();
      authorityClient.dispose();
    }
  },
);
