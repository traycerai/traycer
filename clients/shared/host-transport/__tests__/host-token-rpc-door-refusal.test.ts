import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  HOST_DOOR_REASONS,
  type HostDoorReason,
} from "@traycer/protocol/framework/door-reason";
import {
  clientFrameSchema,
  type HostFatalErrorFrame,
  type HostOpenAckFrame,
  type HostResponseFrame,
} from "@traycer/protocol/framework/ws-protocol";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
} from "@traycer/protocol/framework/index";
import {
  HostRequestAbortedError,
  HostRpcError,
  mayHaveReachedHost,
  RetryableTransportError,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import type { RefusalAwareAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import {
  createHostTokenSource,
  type HostTokenMint,
  type HostTokenMintOutcome,
  type HostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  hostTokenBearerFor,
  hostTokenUnaryRevalidator,
  trackHostTokenMints,
} from "@traycer-clients/shared/auth/host-token-lease";
import type { HostTokenTable } from "@traycer-clients/shared/auth/host-token-store";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { createAuthAwareMessenger } from "../auth-aware-messenger";
import { createRetryingMessenger } from "../retrying-messenger";
import type { DialPriority } from "../dial-priority";
import {
  hostDoorStateOfRefusal,
  type HostDoorState,
  type HostDoorStateKind,
} from "../host-door-state";
import {
  HostTransportFailureError,
  type HostRequestOptions,
} from "../host-messenger";
import { resetNegotiatedManifests } from "../negotiated-manifest-registry";
import { createReleasedHostMemory } from "../released-sign-on";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "../ws-factory";
import { WsRpcClient } from "../ws-rpc-client";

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

const HOST_ID = "rpc-door-host";
const SOCKET_URL = "ws://127.0.0.1/rpc";
const USER_ID = "user-a";
const SIGN_IN = "sign-in-secret";
const HELD_TOKEN = "host-token-1";

interface RpcDoorReasonCase {
  readonly name: string;
  readonly doorReason: string;
  readonly expectedKind: HostDoorStateKind | null;
  readonly expectedMintAttempts: number;
  readonly expectedRequests: number;
  readonly refuseAgainAfterMint: boolean;
}

type RpcDoorOutcome = Omit<RpcDoorReasonCase, "name" | "doorReason">;

// Keyed by every reason, so a new protocol reason fails to compile here until it
// names its outcome.
const RECOGNISED_RPC_DOOR_OUTCOMES: Record<HostDoorReason, RpcDoorOutcome> = {
  keys_unavailable: {
    expectedKind: "keys-unavailable",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  clock_skew: {
    expectedKind: "clock-skew",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  token_expired: {
    expectedKind: "token-expired",
    expectedMintAttempts: 1,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  not_admitted: {
    expectedKind: "not-admitted",
    expectedMintAttempts: 1,
    expectedRequests: 2,
    refuseAgainAfterMint: true,
  },
  enrolment_broken: {
    expectedKind: "enrolment-broken",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  membership_removed: {
    expectedKind: "membership-removed",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  session_revoked: {
    expectedKind: null,
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  host_claimed: {
    expectedKind: "host-claimed",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  // A host gives it only to the probe; on a host-only token it raises nothing.
  owner_sign_in: {
    expectedKind: null,
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  registering: {
    expectedKind: null,
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  // The shared mapping names it; which of the app's doors keeps it is the app's call.
  not_provisioned: {
    expectedKind: "nobody-signed-in",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
  local_record_stalled: {
    expectedKind: "local-record-stalled",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
};

const RPC_DOOR_CASES: readonly RpcDoorReasonCase[] = [
  ...HOST_DOOR_REASONS.map((reason) => ({
    name: reason,
    doorReason: reason,
    ...RECOGNISED_RPC_DOOR_OUTCOMES[reason],
  })),
  {
    name: "a reason this client does not recognise",
    doorReason: "future_door_reason",
    expectedKind: "unrecognised-refusal",
    expectedMintAttempts: 0,
    expectedRequests: 1,
    refuseAgainAfterMint: false,
  },
];

type ParsedFrame = z.infer<typeof clientFrameSchema>;
type ResponseError = NonNullable<HostResponseFrame["error"]>;

class StubWebSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sent: ParsedFrame[] = [];
  private readonly sendWaiters: Array<() => void> = [];

  send(data: string): void {
    this.sent.push(clientFrameSchema.parse(JSON.parse(data)));
    const waiters = this.sendWaiters.splice(0, this.sendWaiters.length);
    for (const resolve of waiters) resolve();
  }

  nextSend(): Promise<void> {
    return new Promise((resolve) => {
      this.sendWaiters.push(resolve);
    });
  }

  close(code: number, reason: string): void {
    void code;
    void reason;
  }

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireClose(code: number, reason: string, wasClean: boolean): void {
    this.onclose?.({ code, reason, wasClean });
  }
  fireMessage(
    frame: HostFatalErrorFrame | HostOpenAckFrame | HostResponseFrame,
  ): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function memoryPersistence(): HostTokenPersistence {
  let table: HostTokenTable = new Map();
  return {
    load: () => Promise.resolve(table),
    update: (change) => {
      table = change(table);
      return Promise.resolve(table);
    },
  };
}

function sessionAck(): HostOpenAckFrame {
  return {
    kind: "openAck",
    manifest: { "host.status": { major: 1, minor: 0 } },
    optionalManifest: { "host.echo": { major: 1, minor: 0 } },
    capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
  };
}

function responseError(
  code: string,
  message: string,
  doorReason: string | undefined,
  retryable: boolean,
): ResponseError {
  if (doorReason === undefined) {
    return retryable ? { code, message, retryable: true } : { code, message };
  }
  return retryable
    ? { code, message, retryable: true, doorReason }
    : { code, message, doorReason };
}

function refusalFrame(
  request: Extract<ParsedFrame, { kind: "request" }>,
  error: ResponseError,
): HostResponseFrame {
  return {
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result: null,
    error,
  };
}

function echoFrame(
  request: Extract<ParsedFrame, { kind: "request" }>,
  echoed: string,
): HostResponseFrame {
  return {
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result: { echoed },
    error: null,
  };
}

function requestFrames(
  frames: readonly ParsedFrame[],
): Extract<ParsedFrame, { kind: "request" }>[] {
  return frames.filter(
    (frame): frame is Extract<ParsedFrame, { kind: "request" }> =>
      frame.kind === "request",
  );
}

function credentialTokens(frames: readonly ParsedFrame[]): string[] {
  const tokens: string[] = [];
  for (const frame of frames) {
    if (frame.kind === "open") tokens.push(frame.token);
    if (frame.kind === "request" && frame.token !== undefined) {
      tokens.push(frame.token);
    }
  }
  return tokens;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function captureRejection(pending: Promise<unknown>): Promise<unknown> {
  return pending.then(
    () => null,
    (cause: unknown) => cause,
  );
}

interface DoorHarness {
  readonly call: (message: string) => Promise<{ readonly echoed: string }>;
  readonly callUntil: (
    message: string,
    signal: AbortSignal,
  ) => Promise<{ readonly echoed: string }>;
  readonly retryingCall: (
    message: string,
  ) => Promise<{ readonly echoed: string }>;
  readonly rawCall: (message: string) => Promise<{ readonly echoed: string }>;
  readonly nextSocket: () => Promise<StubWebSocket>;
  readonly socketAt: (index: number) => StubWebSocket | undefined;
  readonly socketCount: () => number;
  readonly ready: Promise<void>;
  readonly states: HostDoorState[];
  readonly refusals: FatalErrorDetails[];
  readonly minted: string[];
  readonly mintAttempts: number;
  readonly mintSignIns: string[];
  readonly refusedBearer: RefusalAwareAuthRevalidator["revalidateRefusedBearer"];
  readonly expireHeldToken: () => void;
  readonly setNextMintOutcome: (outcome: HostTokenMintOutcome) => void;
  /** The next mint authn is asked for stays unanswered until `answer`. */
  readonly holdNextMint: () => {
    readonly asked: Promise<void>;
    readonly answer: (outcome: HostTokenMintOutcome) => void;
  };
}

function doorHarness(): DoorHarness {
  const states: HostDoorState[] = [];
  const refusals: FatalErrorDetails[] = [];
  const minted: string[] = [];
  let mintAttempts = 0;
  const mintSignIns: string[] = [];
  const initialNow = Date.now();
  const heldExpiresAtMs = initialNow + 3_600_000;
  let currentNow = initialNow;
  let nextMintOutcome: HostTokenMintOutcome | null = null;
  let heldMint: {
    readonly asked: () => void;
    readonly outcome: Promise<HostTokenMintOutcome>;
  } | null = null;
  const mint: HostTokenMint = (_hostId, signInToken) => {
    mintSignIns.push(signInToken);
    mintAttempts += 1;
    if (heldMint !== null) {
      const held = heldMint;
      heldMint = null;
      held.asked();
      return held.outcome;
    }
    if (nextMintOutcome !== null) {
      const outcome = nextMintOutcome;
      nextMintOutcome = null;
      return Promise.resolve(outcome);
    }
    const token = `host-token-${minted.length + 2}`;
    minted.push(token);
    const outcome: HostTokenMintOutcome = {
      kind: "ok",
      token: { token, expiresAtMs: currentNow + 3_600_000 },
    };
    return Promise.resolve(outcome);
  };
  const tokens = createHostTokenSource({
    persistence: memoryPersistence(),
    mint,
    signIn: (userId) => (userId === USER_ID ? SIGN_IN : null),
    now: () => currentNow,
  });
  const hosts = createReleasedHostMemory();
  const sockets: StubWebSocket[] = [];
  const socketWaiters: Array<() => void> = [];
  const factory: IWebSocketFactory = {
    create(url: string, priority: DialPriority): WebSocketLike {
      void url;
      void priority;
      const socket = new StubWebSocket();
      sockets.push(socket);
      const waiters = socketWaiters.splice(0, socketWaiters.length);
      for (const resolve of waiters) resolve();
      return socket;
    },
  };
  let issued = 0;
  const client = new WsRpcClient<typeof testRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: testRegistry,
    requestId: () => {
      issued += 1;
      return `req-${issued}`;
    },
    webSocketFactory: factory,
    dialTimeoutMs: 5_000,
    frameTimeoutMs: 5_000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
    hostBearerFor: hostTokenBearerFor(
      trackHostTokenMints(tokens, hosts),
      (hostId, kind) => {
        states.push({ hostId, kind, detail: null });
      },
    ),
    doorFor: (hostId) => ({
      refused: (details) => {
        refusals.push(details);
        const kind = hostDoorStateOfRefusal(details);
        if (kind === null) return;
        states.push({
          hostId,
          kind,
          detail: {
            code: details.code,
            doorReason: details.doorReason ?? null,
          },
        });
      },
      admitted: () => () => undefined,
    }),
  });
  const recovery = hostTokenUnaryRevalidator({
    tokens,
    hosts,
    currentUserId: () => USER_ID,
    signInRecovery: null,
    onState: (hostId, kind) => {
      states.push({ hostId, kind, detail: null });
    },
    now: () => currentNow,
  });
  const refusedBearer = vi.spyOn(recovery, "revalidateRefusedBearer");
  const auth: RefusalAwareAuthRevalidator = {
    revalidateExpectedBearer: () => Promise.resolve("rejected"),
    revalidateRefusedBearer: (expected, hostId, refusal, callSignal) =>
      recovery.revalidateRefusedBearer(expected, hostId, refusal, callSignal),
    admissionOf: (expected, hostId) => recovery.admissionOf(expected, hostId),
  };
  const wrapped = createAuthAwareMessenger<typeof testRegistry>(
    client,
    auth,
    "always",
  );
  const retrying = createRetryingMessenger(wrapped, {
    maxRetries: 1,
    initialDelayMs: 0,
    maxDelayMs: 0,
    sleep: async () => undefined,
    random: () => 0,
  });
  return {
    states,
    refusals,
    minted,
    mintSignIns,
    get mintAttempts() {
      return mintAttempts;
    },
    refusedBearer,
    expireHeldToken: () => {
      currentNow = heldExpiresAtMs + 1;
    },
    setNextMintOutcome: (outcome) => {
      nextMintOutcome = outcome;
    },
    holdNextMint: () => {
      const asked = deferred<void>();
      const answered = deferred<HostTokenMintOutcome>();
      heldMint = { asked: asked.resolve, outcome: answered.promise };
      return { asked: asked.promise, answer: answered.resolve };
    },
    call: (message) =>
      wrapped.request(
        "host.echo",
        { message },
        optionsFor(
          new MutableBearerLease(SIGN_IN, USER_ID),
          new AbortController().signal,
        ),
      ),
    callUntil: (message, signal) =>
      wrapped.request(
        "host.echo",
        { message },
        optionsFor(new MutableBearerLease(SIGN_IN, USER_ID), signal),
      ),
    retryingCall: (message) =>
      retrying.request(
        "host.echo",
        { message },
        optionsFor(
          new MutableBearerLease(SIGN_IN, USER_ID),
          new AbortController().signal,
        ),
      ),
    rawCall: (message) =>
      client.request(
        "host.echo",
        { message },
        optionsFor(
          new MutableBearerLease(SIGN_IN, USER_ID),
          new AbortController().signal,
        ),
      ),
    socketAt: (index) => sockets[index],
    socketCount: () => sockets.length,
    nextSocket: () =>
      new Promise((resolve) => {
        const existing = sockets[0];
        if (existing !== undefined) {
          resolve(existing);
          return;
        }
        socketWaiters.push(() => {
          const created = sockets[0];
          if (created === undefined) {
            throw new Error("expected the persistent socket");
          }
          resolve(created);
        });
      }),
    ready: tokens
      .adopt(
        USER_ID,
        HOST_ID,
        {
          token: HELD_TOKEN,
          expiresAtMs: heldExpiresAtMs,
        },
        tokens.era(USER_ID),
        () => true,
      )
      .then(() => undefined),
  };
}

function optionsFor(
  bearer: MutableBearerLease,
  abortSignal: AbortSignal,
): HostRequestOptions {
  return {
    idempotencyKey: null,
    replayMustBeKeyed: false,
    requiredHostMethodVersion: null,
    authority: {
      endpoint: { hostId: HOST_ID, websocketUrl: SOCKET_URL },
      bearer,
      abortSignal,
    },
  };
}

async function firstRequest(
  socket: StubWebSocket,
): Promise<Extract<ParsedFrame, { kind: "request" }>> {
  const opened = socket.nextSend();
  socket.fireOpen();
  await opened;
  const requested = socket.nextSend();
  socket.fireMessage(sessionAck());
  await requested;
  const request = requestFrames(socket.sent)[0];
  if (request === undefined) throw new Error("expected the first request");
  return request;
}

async function firstOpen(socket: StubWebSocket): Promise<void> {
  const opened = socket.nextSend();
  socket.fireOpen();
  await opened;
}

function fatalDetails(
  code: string,
  doorReason: string | undefined,
  retryable: boolean,
): FatalErrorDetails {
  return {
    code,
    reason: "refused at the host door",
    incompatibleMethods: null,
    upgradeGuidance: null,
    ...(doorReason === undefined ? {} : { doorReason }),
    ...(retryable ? { retryable: true } : {}),
  };
}

function lastRequest(
  socket: StubWebSocket,
): Extract<ParsedFrame, { kind: "request" }> {
  const frames = requestFrames(socket.sent);
  const last = frames[frames.length - 1];
  if (last === undefined) throw new Error("expected a request frame");
  return last;
}
// Starts one more call on the open socket and returns it with the request it wrote.
async function startCallOn(
  harness: DoorHarness,
  socket: StubWebSocket,
  message: string,
): Promise<{
  readonly pending: Promise<{ readonly echoed: string }>;
  readonly request: Extract<ParsedFrame, { kind: "request" }>;
}> {
  const wrote = socket.nextSend();
  const pending = harness.call(message);
  await wrote;
  return { pending, request: lastRequest(socket) };
}
// Answers a request with a refusal and waits for the one retry the lease sends.
async function refuseAndAwaitRetry(
  socket: StubWebSocket,
  request: Extract<ParsedFrame, { kind: "request" }>,
  error: ResponseError,
): Promise<Extract<ParsedFrame, { kind: "request" }>> {
  const retried = socket.nextSend();
  socket.fireMessage(refusalFrame(request, error));
  await retried;
  return lastRequest(socket);
}
describe("persistent /rpc door refusals through the host-only token", () => {
  afterEach(() => {
    resetNegotiatedManifests();
  });

  it.each(RPC_DOOR_CASES)(
    "raises the door state of a persistent /rpc answer carrying $name",
    async ({
      doorReason,
      expectedKind,
      expectedMintAttempts,
      expectedRequests,
      refuseAgainAfterMint,
    }) => {
      const harness = doorHarness();
      await harness.ready;
      const pending = captureRejection(harness.call("match the stream door"));
      const socket = await harness.nextSocket();
      const first = await firstRequest(socket);
      if (doorReason === "token_expired") {
        harness.expireHeldToken();
        harness.setNextMintOutcome({
          kind: "unavailable",
          detail: "authn unavailable",
        });
      }
      const refusal = responseError(
        "UNAUTHORIZED",
        "host refused the host-only token",
        doorReason,
        false,
      );

      if (refuseAgainAfterMint) {
        const retryWrite = socket.nextSend();
        socket.fireMessage(refusalFrame(first, refusal));
        await retryWrite;
        const second = requestFrames(socket.sent)[1];
        if (second === undefined)
          throw new Error("expected the one post-mint unary retry");
        socket.fireMessage(refusalFrame(second, refusal));
      } else {
        socket.fireMessage(refusalFrame(first, refusal));
      }

      const error = await pending;
      expect(error).toBeInstanceOf(HostRpcError);
      if (!(error instanceof HostRpcError))
        throw new Error("expected the /rpc door refusal");

      expect(harness.mintAttempts).toBe(expectedMintAttempts);
      expect(harness.minted).toHaveLength(
        refuseAgainAfterMint ? expectedMintAttempts : 0,
      );
      expect(requestFrames(socket.sent)).toHaveLength(expectedRequests);
      expect(harness.states.map(({ kind }) => kind)).toEqual(
        expectedKind === null ? [] : [expectedKind],
      );
      expect(error.doorRefusal?.doorReason).toBe(doorReason);
      if (doorReason === "future_door_reason") {
        expect(harness.states[0]).toMatchObject({
          hostId: HOST_ID,
          kind: "unrecognised-refusal",
          detail: {
            code: "UNAUTHORIZED",
            doorReason: "future_door_reason",
          },
        });
      }
    },
  );

  it("mints a fresh token once when a persistent answer says token_expired, and the retry succeeds", async () => {
    const harness = doorHarness();
    await harness.ready;
    const pending = harness.call("again");
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    const retried = socket.nextSend();
    socket.fireMessage(
      refusalFrame(
        first,
        responseError("UNAUTHORIZED", "token expired", "token_expired", false),
      ),
    );
    await retried;
    const second = requestFrames(socket.sent)[1];
    if (second === undefined) throw new Error("expected the retried request");
    socket.fireMessage(echoFrame(second, "again"));
    await expect(pending).resolves.toEqual({ echoed: "again" });
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(harness.mintSignIns).toEqual([SIGN_IN]);
    expect(credentialTokens(socket.sent)).toEqual([
      HELD_TOKEN,
      HELD_TOKEN,
      "host-token-2",
    ]);
    expect(JSON.stringify(socket.sent)).not.toContain(SIGN_IN);
    expect(harness.refusals.map((details) => details.doorReason)).toEqual([
      "token_expired",
    ]);
    expect(harness.states).toEqual([]);
  });

  it.each([
    { doorReason: "not_admitted", error: "not admitted" },
    { doorReason: "token_expired", error: "token expired" },
  ])(
    "mints once more when a token minted after a $doorReason refusal, and admitted, is refused $doorReason on a later call",
    async ({ doorReason, error }) => {
      const harness = doorHarness();
      await harness.ready;
      const refusal = responseError("UNAUTHORIZED", error, doorReason, false);
      const firstCall = harness.call("first change");
      const socket = await harness.nextSocket();
      const first = await firstRequest(socket);
      const admittedRetry = await refuseAndAwaitRetry(socket, first, refusal);
      socket.fireMessage(echoFrame(admittedRetry, "first change"));
      await expect(firstCall).resolves.toEqual({ echoed: "first change" });
      expect(harness.minted).toEqual(["host-token-2"]);
      // The second ownership change makes the admitted token stale.
      const later = await startCallOn(harness, socket, "second change");
      const secondRetry = await refuseAndAwaitRetry(
        socket,
        later.request,
        refusal,
      );
      socket.fireMessage(echoFrame(secondRetry, "second change"));
      await expect(later.pending).resolves.toEqual({
        echoed: "second change",
      });
      expect(harness.mintAttempts).toBe(2);
      expect(harness.minted).toEqual(["host-token-2", "host-token-3"]);
      expect(credentialTokens(socket.sent)).toEqual([
        HELD_TOKEN,
        HELD_TOKEN,
        "host-token-2",
        "host-token-2",
        "host-token-3",
      ]);
      expect(harness.states).toEqual([]);
    },
  );
  it.each([
    { doorReason: "not_admitted", error: "not admitted" },
    { doorReason: "token_expired", error: "token expired" },
  ])(
    "mints once more for $doorReason after the retry on the minted token was answered with a host error that refuses no token",
    async ({ doorReason, error }) => {
      const harness = doorHarness();
      await harness.ready;
      const refusal = responseError("UNAUTHORIZED", error, doorReason, false);
      const firstCall = captureRejection(harness.call("first change"));
      const socket = await harness.nextSocket();
      const first = await firstRequest(socket);
      const answeredRetry = await refuseAndAwaitRetry(socket, first, refusal);
      // The host's door admitted T2 and the call itself failed: an app error.
      socket.fireMessage(
        refusalFrame(
          answeredRetry,
          responseError("RPC_ERROR", "no such thing", undefined, false),
        ),
      );
      const appError = await firstCall;
      expect(appError).toBeInstanceOf(HostRpcError);
      if (!(appError instanceof HostRpcError)) {
        throw new Error("expected the host's own error");
      }
      expect(appError.code).toBe("RPC_ERROR");
      expect(harness.minted).toEqual(["host-token-2"]);
      // The second ownership change makes the admitted token stale.
      const later = await startCallOn(harness, socket, "second change");
      const secondRetry = await refuseAndAwaitRetry(
        socket,
        later.request,
        refusal,
      );
      socket.fireMessage(echoFrame(secondRetry, "second change"));
      await expect(later.pending).resolves.toEqual({
        echoed: "second change",
      });
      expect(harness.mintAttempts).toBe(2);
      expect(harness.minted).toEqual(["host-token-2", "host-token-3"]);
      expect(credentialTokens(socket.sent)).toEqual([
        HELD_TOKEN,
        HELD_TOKEN,
        "host-token-2",
        "host-token-2",
        "host-token-3",
      ]);
      expect(harness.states).toEqual([]);
    },
  );
  it.each([
    {
      doorReason: "not_admitted",
      error: "not admitted",
      states: [{ hostId: HOST_ID, kind: "not-admitted", detail: null }],
    },
    { doorReason: "token_expired", error: "token expired", states: [] },
  ])(
    "does not count an older host's token refusal as admission: a later $doorReason on the minted token stays final",
    async ({ doorReason, error, states }) => {
      const harness = doorHarness();
      await harness.ready;
      const refusal = responseError("UNAUTHORIZED", error, doorReason, false);
      const firstCall = captureRejection(harness.call("first change"));
      const socket = await harness.nextSocket();
      const first = await firstRequest(socket);
      const olderRetry = await refuseAndAwaitRetry(socket, first, refusal);
      // UNAUTHORIZED with no doorReason: an older host refusing the token itself.
      socket.fireMessage(
        refusalFrame(
          olderRetry,
          responseError("UNAUTHORIZED", "token refused", undefined, false),
        ),
      );
      const olderError = await firstCall;
      expect(olderError).toBeInstanceOf(HostRpcError);
      if (!(olderError instanceof HostRpcError)) {
        throw new Error("expected the older host's refusal");
      }
      expect(olderError.code).toBe("UNAUTHORIZED");
      // The messenger asks the lease for nothing more: no further mint.
      expect(harness.minted).toEqual(["host-token-2"]);
      expect(requestFrames(socket.sent)).toHaveLength(2);
      const later = await startCallOn(harness, socket, "second change");
      const laterOutcome = captureRejection(later.pending);
      socket.fireMessage(refusalFrame(later.request, refusal));
      expect(await laterOutcome).toBeInstanceOf(HostRpcError);
      expect(harness.minted).toEqual(["host-token-2"]);
      expect(harness.mintAttempts).toBe(1);
      expect(requestFrames(socket.sent)).toHaveLength(3);
      expect(harness.states).toEqual(states);
    },
  );
  it("keeps the minted token's bound when its retry ends unanswered and nothing else is answered", async () => {
    const harness = doorHarness();
    await harness.ready;
    const refusal = responseError(
      "UNAUTHORIZED",
      "not admitted",
      "not_admitted",
      false,
    );
    const firstCall = captureRejection(harness.call("first change"));
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    await refuseAndAwaitRetry(socket, first, refusal);
    expect(harness.minted).toEqual(["host-token-2"]);
    // The retry on T2 is on the wire; the socket drops before any answer.
    socket.fireClose(1006, "peer-dropped", false);
    const dropped = await firstCall;
    expect(dropped).toBeInstanceOf(HostTransportFailureError);
    expect(mayHaveReachedHost(dropped)).toBe(true);
    expect(harness.states).toEqual([]);
    // A later call on T2 is the first answer T2 gets, and that answer is a refusal.
    const later = captureRejection(harness.call("second change"));
    await vi.waitFor(() => expect(harness.socketCount()).toBe(2));
    const redialed = harness.socketAt(1);
    if (redialed === undefined) throw new Error("expected the redialed socket");
    const laterRequest = await firstRequest(redialed);
    redialed.fireMessage(refusalFrame(laterRequest, refusal));
    const laterError = await later;
    expect(laterError).toBeInstanceOf(HostRpcError);
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(harness.mintAttempts).toBe(1);
    expect(requestFrames(redialed.sent)).toHaveLength(1);
    expect(credentialTokens(redialed.sent)).toEqual([
      "host-token-2",
      "host-token-2",
    ]);
    expect(harness.states).toEqual([
      { hostId: HOST_ID, kind: "not-admitted", detail: null },
    ]);
  });
  it("does not count an older host's reasonless TEAM_MEMBERSHIP_REQUIRED answer as admission: a later not_admitted on the minted token stays final", async () => {
    const harness = doorHarness();
    await harness.ready;
    const refusal = responseError(
      "UNAUTHORIZED",
      "not admitted",
      "not_admitted",
      false,
    );
    const firstCall = captureRejection(harness.call("first change"));
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    const olderRetry = await refuseAndAwaitRetry(socket, first, refusal);
    // `responseError` takes the code as a plain string, so the raw wire code goes
    // out as is; the client narrows it, as it is not one of its RPC error codes.
    socket.fireMessage(
      refusalFrame(
        olderRetry,
        responseError(
          "TEAM_MEMBERSHIP_REQUIRED",
          "membership required",
          undefined,
          false,
        ),
      ),
    );
    const olderError = await firstCall;
    expect(olderError).toBeInstanceOf(HostRpcError);
    if (!(olderError instanceof HostRpcError)) {
      throw new Error("expected the older host's refusal");
    }
    expect(olderError.code).toBe("RPC_ERROR");
    expect(olderError.doorRefusal).toBeNull();
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(requestFrames(socket.sent)).toHaveLength(2);
    expect(harness.states).toEqual([]);
    // The later not_admitted on T2: T2 was never admitted, so it is final.
    const later = await startCallOn(harness, socket, "second change");
    const laterOutcome = captureRejection(later.pending);
    socket.fireMessage(refusalFrame(later.request, refusal));
    expect(await laterOutcome).toBeInstanceOf(HostRpcError);
    expect(harness.mintAttempts).toBe(1);
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(requestFrames(socket.sent)).toHaveLength(3);
    expect(harness.states).toEqual([
      { hostId: HOST_ID, kind: "not-admitted", detail: null },
    ]);
  });
  it("keeps a token minted after not_admitted final when its first use is refused, and a later call on it", async () => {
    const harness = doorHarness();
    await harness.ready;
    const refusal = responseError(
      "UNAUTHORIZED",
      "not admitted",
      "not_admitted",
      false,
    );
    const firstCall = captureRejection(harness.call("join"));
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    const refusedAtOnce = await refuseAndAwaitRetry(socket, first, refusal);
    socket.fireMessage(refusalFrame(refusedAtOnce, refusal));
    const error = await firstCall;
    expect(error).toBeInstanceOf(HostRpcError);
    if (!(error instanceof HostRpcError)) {
      throw new Error("expected the second refusal");
    }
    expect(error.fatalDetails).toBeNull();
    expect(error.doorRefusal?.doorReason).toBe("not_admitted");
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(harness.states).toEqual([
      { hostId: HOST_ID, kind: "not-admitted", detail: null },
    ]);
    // A later call on that same token, refused, is final too: no mint, no retry.
    const later = await startCallOn(harness, socket, "again");
    const laterOutcome = captureRejection(later.pending);
    socket.fireMessage(refusalFrame(later.request, refusal));
    const laterError = await laterOutcome;
    expect(laterError).toBeInstanceOf(HostRpcError);
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(harness.mintAttempts).toBe(1);
    expect(requestFrames(socket.sent)).toHaveLength(3);
    expect(credentialTokens(socket.sent)).toEqual([
      HELD_TOKEN,
      HELD_TOKEN,
      "host-token-2",
      "host-token-2",
    ]);
    expect(harness.states.map(({ kind }) => kind)).toEqual([
      "not-admitted",
      "not-admitted",
    ]);
  });
  it("keeps a token minted after token_expired final when its first use is refused, and a later call on it", async () => {
    const harness = doorHarness();
    await harness.ready;
    const refusal = responseError(
      "UNAUTHORIZED",
      "token expired",
      "token_expired",
      false,
    );
    const firstCall = captureRejection(harness.call("join"));
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    const refusedAtOnce = await refuseAndAwaitRetry(socket, first, refusal);
    socket.fireMessage(refusalFrame(refusedAtOnce, refusal));
    const error = await firstCall;
    expect(error).toBeInstanceOf(HostRpcError);
    if (!(error instanceof HostRpcError)) {
      throw new Error("expected the second refusal");
    }
    expect(error.doorRefusal?.doorReason).toBe("token_expired");
    expect(harness.minted).toEqual(["host-token-2"]);
    const later = await startCallOn(harness, socket, "again");
    const laterOutcome = captureRejection(later.pending);
    socket.fireMessage(refusalFrame(later.request, refusal));
    expect(await laterOutcome).toBeInstanceOf(HostRpcError);
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(harness.mintAttempts).toBe(1);
    expect(requestFrames(socket.sent)).toHaveLength(3);
    expect(harness.states).toEqual([]);
  });
  it("does not clear a minted token's bound when a call that started before the mint is answered", async () => {
    const harness = doorHarness();
    await harness.ready;
    const refusal = responseError(
      "UNAUTHORIZED",
      "not admitted",
      "not_admitted",
      false,
    );
    // A started on the held token and is still waiting for its answer.
    const slow = harness.call("slow");
    const socket = await harness.nextSocket();
    const slowRequest = await firstRequest(socket);
    // B starts on the same token, is refused, and its retry carries the minted one.
    const refused = await startCallOn(harness, socket, "refused");
    const refusedOutcome = captureRejection(refused.pending);
    const retry = await refuseAndAwaitRetry(socket, refused.request, refusal);
    expect(harness.minted).toEqual(["host-token-2"]);
    // A is answered now: it proves the held token, not the minted one.
    socket.fireMessage(echoFrame(slowRequest, "slow"));
    await expect(slow).resolves.toEqual({ echoed: "slow" });
    // The minted token's first use is refused: still final, so no further mint.
    socket.fireMessage(refusalFrame(retry, refusal));
    expect(await refusedOutcome).toBeInstanceOf(HostRpcError);
    expect(harness.minted).toEqual(["host-token-2"]);
    expect(harness.mintAttempts).toBe(1);
    expect(harness.states).toEqual([
      { hostId: HOST_ID, kind: "not-admitted", detail: null },
    ]);
  });
  it("keeps keys_unavailable state on a retryable reply without minting", async () => {
    const harness = doorHarness();
    await harness.ready;
    const pending = captureRejection(harness.call("transient"));
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    socket.fireMessage(
      refusalFrame(
        first,
        responseError(
          "NETWORK_ERROR",
          "verifier unreachable",
          "keys_unavailable",
          true,
        ),
      ),
    );
    const error = await pending;
    expect(error).toBeInstanceOf(RetryableTransportError);
    expect(error).toMatchObject({
      fatalDetails: {
        code: "NETWORK_ERROR",
        doorReason: "keys_unavailable",
        retryable: true,
      },
      doorRefusal: {
        code: "NETWORK_ERROR",
        doorReason: "keys_unavailable",
        retryable: true,
      },
    });
    expect(harness.minted).toEqual([]);
    expect(harness.states).toEqual([
      {
        hostId: HOST_ID,
        kind: "keys-unavailable",
        detail: { code: "NETWORK_ERROR", doorReason: "keys_unavailable" },
      },
    ]);
    expect(harness.refusals.map(({ doorReason }) => doorReason)).toEqual([
      "keys_unavailable",
    ]);
    expect(credentialTokens(socket.sent)).toEqual([HELD_TOKEN, HELD_TOKEN]);
  });

  it.each([
    "UNAUTHORIZED",
    "TEAM_MEMBERSHIP_REQUIRED",
    "TEAM_MEMBERSHIP_UNAVAILABLE",
  ])(
    "retries a reasonless retryable /rpc OPEN refusal for %s without door state",
    async (code) => {
      const harness = doorHarness();
      await harness.ready;
      const pending = harness.retryingCall("retry the open");
      const firstSocket = await harness.nextSocket();
      await firstOpen(firstSocket);
      firstSocket.fireMessage({
        kind: "fatalError",
        details: fatalDetails(code, undefined, true),
      });

      await vi.waitFor(() => expect(harness.socketCount()).toBe(2));
      const secondSocket = harness.socketAt(1);
      if (secondSocket === undefined)
        throw new Error("expected the retry socket");
      const request = await firstRequest(secondSocket);
      secondSocket.fireMessage(echoFrame(request, "retry the open"));

      await expect(pending).resolves.toEqual({ echoed: "retry the open" });
      expect(harness.states).toEqual([]);
      expect(harness.refusals).toHaveLength(1);
      expect(harness.refusals[0]).toMatchObject({ code, retryable: true });
      expect(harness.refusals[0]?.doorReason).toBeUndefined();
    },
  );

  it.each([
    {
      name: "host-wide enrolment_broken",
      code: "UNAUTHORIZED",
      reason: "enrolment_broken",
      sockets: 1,
    },
    {
      name: "caller-specific not_admitted",
      code: "TEAM_MEMBERSHIP_REQUIRED",
      reason: "not_admitted",
      sockets: 2,
    },
  ])("separates concurrent /rpc opens for $name", async (testCase) => {
    const harness = doorHarness();
    await harness.ready;
    const first = captureRejection(harness.rawCall("first"));
    const waiting = captureRejection(harness.rawCall("waiting"));
    const socket = await harness.nextSocket();
    await firstOpen(socket);
    const refusal = fatalDetails(testCase.code, testCase.reason, false);
    socket.fireMessage({ kind: "fatalError", details: refusal });
    await first;

    await vi.waitFor(() =>
      expect(harness.socketCount()).toBe(testCase.sockets),
    );
    if (testCase.sockets === 1) {
      await waiting;
    } else {
      const ownSocket = harness.socketAt(1);
      if (ownSocket === undefined)
        throw new Error("expected the waiter's socket");
      await firstOpen(ownSocket);
      ownSocket.fireMessage({ kind: "fatalError", details: refusal });
      await waiting;
    }
    expect(harness.socketCount()).toBe(testCase.sockets);
  });

  it.each([
    { code: "FORBIDDEN", expected: [] },
    { code: "UNAUTHORIZED", expected: ["older-host"] },
    { code: "TEAM_MEMBERSHIP_REQUIRED", expected: ["older-host"] },
    { code: "TEAM_MEMBERSHIP_UNAVAILABLE", expected: [] },
    { code: "INCOMPATIBLE", expected: [] },
    { code: "REMOTE_ACCESS_OFF", expected: [] },
    { code: "HOST_RESTARTING", expected: [] },
  ])(
    "a /rpc open refused without a reason under $code is rethrown and raises only the state its code earns",
    async ({ code, expected }) => {
      const harness = doorHarness();
      await harness.ready;
      const pending = captureRejection(harness.rawCall("refused"));
      const socket = await harness.nextSocket();
      await firstOpen(socket);
      socket.fireMessage({
        kind: "fatalError",
        details: fatalDetails(code, undefined, false),
      });
      const error = await pending;
      expect(error).toBeInstanceOf(HostRpcError);
      if (!(error instanceof HostRpcError))
        throw new Error("expected the refused open to be rethrown");
      expect(error.fatalDetails?.code).toBe(code);
      expect(harness.states.map(({ kind }) => kind)).toEqual(expected);
    },
  );

  it("does not refresh a host-token request for enrolment_broken", async () => {
    const harness = doorHarness();
    await harness.ready;
    const pending = captureRejection(harness.call("host-wide refusal"));
    const socket = await harness.nextSocket();
    const request = await firstRequest(socket);
    socket.fireMessage(
      refusalFrame(
        request,
        responseError(
          "UNAUTHORIZED",
          "host enrolment is broken",
          "enrolment_broken",
          false,
        ),
      ),
    );
    const error = await pending;
    expect(error).toBeInstanceOf(HostRpcError);
    if (!(error instanceof HostRpcError))
      throw new Error("expected the host refusal");
    expect(error.doorRefusal?.doorReason).toBe("enrolment_broken");
    expect(harness.refusedBearer).not.toHaveBeenCalled();
    expect(harness.minted).toEqual([]);
  });

  it("a per-request answer without a doorReason raises no door state and reaches its caller", async () => {
    const harness = doorHarness();
    await harness.ready;
    const pending = captureRejection(harness.call("older"));
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    socket.fireMessage(
      refusalFrame(
        first,
        responseError(
          "UNAUTHORIZED",
          "Invalid or expired token",
          undefined,
          false,
        ),
      ),
    );
    const error = await pending;
    expect(error).toBeInstanceOf(HostRpcError);
    if (!(error instanceof HostRpcError)) {
      throw new Error("expected the undirected refusal");
    }
    expect(error.code).toBe("UNAUTHORIZED");
    expect(error.doorRefusal).toBeNull();
    expect(harness.minted).toEqual([]);
    expect(harness.states).toEqual([]);
    expect(requestFrames(socket.sent)).toHaveLength(1);
  });

  it("raises the door state from a persistent answer's doorReason", async () => {
    const harness = doorHarness();
    await harness.ready;
    const pending = captureRejection(harness.call("removed"));
    const socket = await harness.nextSocket();
    const first = await firstRequest(socket);
    socket.fireMessage(
      refusalFrame(
        first,
        responseError(
          "TEAM_MEMBERSHIP_REQUIRED",
          "membership removed",
          "membership_removed",
          false,
        ),
      ),
    );
    const error = await pending;
    expect(error).toBeInstanceOf(HostRpcError);
    expect(harness.minted).toEqual([]);
    expect(harness.states.map(({ kind }) => kind)).toEqual([
      "membership-removed",
    ]);
    expect(JSON.stringify(socket.sent)).not.toContain(SIGN_IN);
  });

  describe("a fresh mint's failure after the call that asked for it", () => {
    // A not_admitted refusal of the held token starts a fresh mint; the call is
    // that mint's caller, and the mint is answered `not-admitted`.
    async function refuseAndHoldFreshMint(signal: AbortSignal) {
      const harness = doorHarness();
      await harness.ready;
      const freshMint = harness.holdNextMint();
      const pending = captureRejection(harness.callUntil("held mint", signal));
      const socket = await harness.nextSocket();
      const first = await firstRequest(socket);
      socket.fireMessage(
        refusalFrame(
          first,
          responseError("UNAUTHORIZED", "not admitted", "not_admitted", false),
        ),
      );
      await freshMint.asked;
      return { harness, pending, answer: freshMint.answer };
    }

    it("raises nothing when the call was aborted during the mint, and the call ends aborted", async () => {
      const controller = new AbortController();
      const { harness, pending, answer } = await refuseAndHoldFreshMint(
        controller.signal,
      );
      controller.abort();
      answer({ kind: "not-admitted" });

      expect(await pending).toBeInstanceOf(HostRequestAbortedError);
      expect(harness.states).toEqual([]);
    });

    it("raises not-admitted when the call is still live as the mint is answered (guard)", async () => {
      const { harness, pending, answer } = await refuseAndHoldFreshMint(
        new AbortController().signal,
      );
      answer({ kind: "not-admitted" });

      expect(await pending).toBeInstanceOf(HostRpcError);
      expect(harness.states.map(({ kind }) => kind)).toEqual(["not-admitted"]);
    });
  });
});
