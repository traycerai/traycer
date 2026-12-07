import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  processReleasedHosts,
  type HostInstance,
  type ReleasedSignOn,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { nameReason } from "../../internal/__tests__/released-memory-test-support";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
} from "../../../../shared/host-transport/i-stream-session";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostCredentialState } from "@traycer/protocol/framework/stream-ws-protocol";
import type {
  HostCredentialMintOutcome,
  HostCredentialMintRequest,
} from "../../../../shared/host-transport/host-credential-mint-flow";
import type { StreamAuthRevalidator } from "../../../../shared/auth/bearer-revalidator";
import type { OpenFrameBearerSource } from "../../../../shared/auth/bearer-source";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { HostTokenTable } from "@traycer-clients/shared/auth/host-token-store";
import type { HostPidMetadata } from "../pid-metadata";
import type { HostTransportEndpoint } from "../../../../shared/host-transport/ws-rpc-client";
import type { StreamMethodSupport } from "../../../../shared/host-transport/ws-stream-client";
import { config } from "../../config";

// Pins `provisionInstalledHostCredential`'s own orchestration: the
// bounded-lap ack/mint/verify loop, independent of `WsStreamClient`'s
// internal single-flight-per-host mint bookkeeping (that machinery has its
// own suite in `ws-stream-client.test.ts`). `WsStreamClient` is replaced
// wholesale with a fake that captures its constructor options, so tests
// drive the flow directly: call the captured `onHostCredentialState(hostId,
// state)` to deliver an ack, and `hostCredentialMint(request)` to simulate
// the client's own mint invocation on a non-active ack.
//
// The headline invariant (case 3 below) is ordering: on a non-active ack the
// module must let the mint SETTLE before it closes that lap's handoff
// session - closing early would race the provision frame's flush. A
// call-order array pinned across the fake session's `close()` and the mint
// promise's own resolution catches a regression that closes under the
// write.

type HostCredentialMintCallback = (
  request: HostCredentialMintRequest,
) => Promise<HostCredentialMintOutcome>;

interface CapturedStreamClientOptions {
  readonly onClientClosed: (message: string) => void;
  readonly onHostCredentialState: (
    hostId: string,
    state: HostCredentialState,
  ) => void;
  readonly releasedSignOn: ReleasedSignOn | null;
  readonly userId: string;
  readonly hostCredentialMint: HostCredentialMintCallback | null;
  readonly endpoint: () => HostTransportEndpoint | null;
  // What the stream presents for the host a socket was selected for.
  readonly bearer: (hostId: string) => OpenFrameBearerSource | null;
  // The probe wires this so an expired access token can be refreshed instead
  // of making the first UNAUTHORIZED terminal; tests drive it directly.
  readonly auth: StreamAuthRevalidator | null;
  // The probe reports each admitted open here; tests call it to stand in for
  // one.
  readonly door: {
    readonly admitted: (instance: HostInstance) => () => void;
    readonly refused: (
      details: FatalErrorDetails,
      instance: HostInstance,
    ) => void;
  };
}

const mocks = vi.hoisted(() => {
  class FakeStreamSession implements IStreamSession {
    statusHandler: StatusChangeHandler | null = null;
    closed = false;

    // Idempotent, like the real session's `close()` - and it's the write
    // side of the ordering invariant this suite exists to pin.
    readonly close = vi.fn((): void => {
      if (this.closed) return;
      this.closed = true;
      mocks.callOrder.push("close");
    });

    sendClientFrame(): void {}

    onServerFrame(): void {}

    onStatusChange(handler: StatusChangeHandler): void {
      this.statusHandler = handler;
    }

    hasSentOpenRequest(): boolean {
      return false;
    }
    requestReconnect(): void {}

    getNegotiatedSchemaVersion(): SchemaVersion | null {
      return null;
    }

    // Test-only driver: simulates the transport reporting a status
    // transition (e.g. "open", or a fatal "closed") on this session.
    emitStatus(
      status: StreamConnectionStatus,
      reason: StreamCloseReason | null,
      retryCause: Parameters<StatusChangeHandler>[2] | undefined,
    ): void {
      this.statusHandler?.(status, reason, retryCause ?? null, null);
    }
  }

  // Lap index is derived from `mocks.sessions.length` (not a counter closed
  // over here) precisely because that array is reset in `beforeEach` - a
  // separate counter declared in this once-per-file `vi.hoisted` callback
  // would keep incrementing across every test in the file instead of
  // restarting at 1 for each one.
  const subscribeMock = vi.fn(
    (_method: string, _params: unknown): FakeStreamSession => {
      const session = new FakeStreamSession();
      mocks.sessions.push(session);
      const lapIndex = mocks.sessions.length;
      const hook = mocks.onSessionCreated;
      if (hook !== null) {
        hook(session, lapIndex);
      }
      return session;
    },
  );

  const clientCloseMock = vi.fn((_reason: string): void => undefined);
  const methodSupportState: { value: StreamMethodSupport } = {
    value: "supported",
  };

  class FakeWsStreamClient {
    constructor(options: CapturedStreamClientOptions) {
      mocks.capturedOptions = options;
    }

    subscribe = subscribeMock;
    close = clientCloseMock;
    getMethodSupport(_method: string): StreamMethodSupport {
      return methodSupportState.value;
    }
  }

  // Default: no credential to hand back. Individual tests override via
  // `mockResolvedValueOnce` / `mockRejectedValueOnce` for the laps that
  // actually invoke it.
  const mintFlowMock = vi.fn(
    (_request: HostCredentialMintRequest): Promise<HostCredentialMintOutcome> =>
      Promise.resolve({ kind: "unavailable" }),
  );
  // Typed with just the fields tests need (`signal`, `onUnauthorized`)
  // rather than the mint flow's full options shape - the real call site
  // (source, not this mock) is still checked against the real signature, so
  // this only needs to be wide enough for `.mock.calls` to expose what the
  // probe actually wired.
  const createMintFlowMock = vi.fn(
    (_options: {
      readonly signal: AbortSignal | null;
      readonly onUnauthorized: (() => void) | null;
      readonly bearer: () => string | null;
    }) => mintFlowMock,
  );

  const readHostPidMetadataMock = vi.fn(
    async (): Promise<HostPidMetadata | null> => null,
  );
  const isValidLocalHostWebsocketUrlMock = vi.fn(
    (_url: string): boolean => true,
  );

  // The credentials store is mocked wholesale: the real one resolves paths
  // under the operator's actual `~/.traycer` and its `rotate` spends a
  // single-use refresh token. `revalidateCurrentContextMock` is what tests
  // drive to simulate a refresh outcome.
  const revalidateCurrentContextMock = vi.fn(
    async (): Promise<"rotated" | "rejected" | "network-error"> => "rotated",
  );
  const storeDisposeMock = vi.fn((): void => undefined);
  const createCliCredentialsStoreMock = vi.fn(() => ({
    dispose: storeDisposeMock,
  }));
  // Same rationale as `createMintFlowMock` above: typed just wide enough to
  // expose `signal` from `.mock.calls`.
  const providedLease: {
    current: {
      readonly rotate: (token: string) => void;
      readonly getBearerToken: () => string;
    } | null;
  } = { current: null };
  const siblingSave: { signIn: string | null } = { signIn: null };
  // When set, the next adopting read of the revalidator is held until `release` settles.
  const adoptHold: {
    current: {
      readonly reached: () => void;
      readonly release: Promise<void>;
    } | null;
  } = { current: null };
  // When set, run once the gate has judged, before the lap loop gets its answer.
  const gateJudged: { after: (() => Promise<void>) | null } = { after: null };
  const createStoreBackedRevalidatorMock = vi.fn(
    (args: {
      readonly signal: AbortSignal | null;
      readonly lease: {
        readonly rotate: (token: string) => void;
        readonly getBearerToken: () => string;
      };
    }) => {
      providedLease.current = args.lease;
      return {
        revalidateCurrentContext: revalidateCurrentContextMock,
        // A sibling's sign-in, once saved, reaches the lease through the adopting read.
        adoptStoredSignIn: async () => {
          const hold = adoptHold.current;
          if (hold !== null) {
            adoptHold.current = null;
            hold.reached();
            await hold.release;
          }
          if (siblingSave.signIn !== null)
            args.lease.rotate(siblingSave.signIn);
        },
        // The fake rotates no lease: a rotation it accepts installed the
        // sign-in the lease holds, which the next mint is sent with.
        rotateSignIn: async () => {
          // The sign-in the rotation tries, read before it runs, as the store reads `current`.
          const tried = args.lease.getBearerToken();
          const outcome: unknown = await revalidateCurrentContextMock();
          return {
            outcome,
            installed:
              outcome === "rotated" ? args.lease.getBearerToken() : null,
            refused: outcome === "rejected" ? tried : null,
            accepted: null,
          };
        },
      };
    },
  );

  return {
    hostRpcMock: vi.fn(),
    callOrder: [] as string[],
    sessions: [] as FakeStreamSession[],
    capturedOptions: null as CapturedStreamClientOptions | null,
    hostTokenTable: new Map() as HostTokenTable,
    hostTokenMintMock: vi.fn(),
    hostTokenRecoveryResult: null as string | null,
    providedLease,
    siblingSave,
    adoptHold,
    gateJudged,
    // Fired synchronously from inside `subscribe()`, once per lap, with the
    // just-created session and its 1-based lap index. Tests use it to
    // schedule (via `setTimeout(..., 0)`) their simulated ack/status
    // delivery for AFTER `observeNextAck`'s executor has finished binding
    // its observer - firing synchronously here would race that binding and
    // silently drop the ack.
    onSessionCreated: null as
      | ((session: FakeStreamSession, lapIndex: number) => void)
      | null,
    FakeWsStreamClient,
    subscribeMock,
    clientCloseMock,
    methodSupportState,
    mintFlowMock,
    createMintFlowMock,
    readHostPidMetadataMock,
    isValidLocalHostWebsocketUrlMock,
    revalidateCurrentContextMock,
    storeDisposeMock,
    createCliCredentialsStoreMock,
    createStoreBackedRevalidatorMock,
  };
});

vi.mock(
  "../../../../shared/host-transport/ws-stream-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-transport/ws-stream-client")
      >();
    return { ...actual, WsStreamClient: mocks.FakeWsStreamClient };
  },
);

vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return {
    ...actual,
    createCliCredentialsStore: mocks.createCliCredentialsStoreMock,
    createStoreBackedRevalidator: mocks.createStoreBackedRevalidatorMock,
  };
});

vi.mock("../../internal/cli-host-tokens", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/cli-host-tokens")>();
  return {
    ...actual,
    acquireCliSignIn: async (
      ...args: Parameters<typeof actual.acquireCliSignIn>
    ) => {
      const handle = await actual.acquireCliSignIn(...args);
      return {
        ...handle,
        tokens: {
          ...handle.tokens,
          refusalEndingCommandNow: async (hostId: string) => {
            const ending = await handle.tokens.refusalEndingCommandNow(hostId);
            const after = mocks.gateJudged.after;
            if (after !== null) {
              mocks.gateJudged.after = null;
              await after();
            }
            return ending;
          },
        },
      };
    },
  };
});

vi.mock("../../auth/host-credential-mint", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../auth/host-credential-mint")>();
  return {
    ...actual,
    createCliHostCredentialMintFlow: mocks.createMintFlowMock,
  };
});

// Only a repeat claim asks the running process for its binding.
vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    callHostRpcAtResolvedEndpoint: (
      ...callArgs: Parameters<typeof actual.callHostRpcAtResolvedEndpoint>
    ) => mocks.hostRpcMock(...callArgs),
  };
});

vi.mock("../pid-metadata", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: mocks.readHostPidMetadataMock,
    isValidLocalHostWebsocketUrl: mocks.isValidLocalHostWebsocketUrlMock,
  };
});

vi.mock(
  "@traycer-clients/shared/auth/host-token-file",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/auth/host-token-file")
      >();
    return {
      ...actual,
      ...(
        await import("../../internal/__tests__/host-token-file-test-support")
      ).hostTokenFileOver({
        load: async () => mocks.hostTokenTable,
        update: async (change: (table: HostTokenTable) => HostTokenTable) => {
          mocks.hostTokenTable = change(mocks.hostTokenTable);
          return mocks.hostTokenTable;
        },
      }),
    };
  },
);
vi.mock("@traycer/protocol/config/credentials", async (importOriginal) =>
  (
    await import("../../internal/__tests__/host-token-file-test-support")
  ).credentialsHolding(
    await importOriginal<
      typeof import("@traycer/protocol/config/credentials")
    >(),
    () => storedAccountRead(),
  ),
);

vi.mock(
  "@traycer-clients/shared/host-transport/remote/grant-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/grant-client")
      >();
    return { ...actual, mintHostTokenViaHttp: mocks.hostTokenMintMock };
  },
);

import {
  provisionInstalledHostCredential,
  type HostCredentialProvisionOutcome,
  type ProvisionHostCredentialOptions,
} from "../credential-provisioning";
import { noopLogger } from "../../logger";
import { formatCredentialProvisionNote } from "../install-auth";
import { nextCasePerson } from "../../internal/__tests__/case-person-test-support";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Manually-settled promise, used only where a test needs to control exactly
// WHEN the mint resolves relative to other events (the ordering test).
function createDeferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolveFn: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: (value: T): void => {
      if (resolveFn === null) {
        throw new Error("deferred resolved before its executor ran");
      }
      resolveFn(value);
    },
  };
}

function capturedProbeOptions(): CapturedStreamClientOptions {
  const options = mocks.capturedOptions;
  if (options === null) {
    throw new Error("WsStreamClient was never constructed");
  }
  return options;
}

function capturedClientOptions(): CapturedStreamClientOptions & {
  readonly hostCredentialMint: NonNullable<
    CapturedStreamClientOptions["hostCredentialMint"]
  >;
} {
  const options = capturedProbeOptions();
  const mint = options.hostCredentialMint;
  if (mint === null) {
    throw new Error("the probe installed no delegated credential mint");
  }
  return { ...options, hostCredentialMint: mint };
}

// The onUnauthorized hook the probe wires into
// `createCliHostCredentialMintFlow` - captured from the mock factory's own
// call args, distinct from `capturedClientOptions` (the stream client).
function capturedMintFlowOptions(): {
  readonly signal: AbortSignal | null;
  readonly onUnauthorized: (() => void) | null;
  readonly bearer: () => string | null;
} {
  const call = mocks.createMintFlowMock.mock.calls[0];
  if (call === undefined) {
    throw new Error("createCliHostCredentialMintFlow was never called");
  }
  return call[0];
}

/** The probe's own lease, which the credentials store rotates in place. */
function capturedProbeLease(): { readonly rotate: (token: string) => void } {
  const call = mocks.createStoreBackedRevalidatorMock.mock.calls[0];
  if (call === undefined) {
    throw new Error("the credentials revalidator was never created");
  }
  return call[0].lease;
}

function makeOptions(
  overrides: Partial<ProvisionHostCredentialOptions>,
): ProvisionHostCredentialOptions {
  return {
    environment: "production",
    auth: {
      token: "test-bearer-token",
      authnBaseUrl: "https://authn.test",
      userId: caseUserId,
    },
    deadlineMs: 2_000,
    progress: () => undefined,
    logger: noopLogger,
    ...overrides,
  };
}

function localHostMetadata(): HostPidMetadata {
  return {
    pid: process.pid,
    hostId: "host-1",
    version: "1.0.0",
    websocketUrl: "ws://127.0.0.1:9/rpc",
    startedAt: "2026-11-15T00:00:00.000Z",
    processStartIdentity: null,
    processStartIdentityRead: "absent",
    layer0: null,
    layer0Slot: null,
  };
}

function provisionedOutcome(): HostCredentialMintOutcome {
  return {
    kind: "provisioned",
    token: "minted-token",
    refreshToken: "minted-refresh",
    familyId: "family-1",
    provisionedAt: "2026-01-01T00:00:00.000Z",
    expiresIn: 600,
  };
}

const TOKEN_EXPIRED_REFUSAL = {
  code: "UNAUTHORIZED",
  reason: "host refused the token",
  incompatibleMethods: null,
  upgradeGuidance: null,
  doorReason: "token_expired",
} as const;

const NOT_A_MEMBER_MESSAGE =
  "traycer: This computer belongs to a team. This account is not a member. Switch accounts to use Traycer here. Run `traycer login` to switch accounts.";

function probeSignal(): AbortSignal {
  const signal = mocks.createStoreBackedRevalidatorMock.mock.calls[0][0].signal;
  if (signal === null) {
    throw new Error("expected the probe to wire a signal");
  }
  return signal;
}

function fatalReason(reason: string, code: string): StreamCloseReason {
  return doorFatalReason(reason, code, {});
}

/** A fatal close with what a host's door adds to it. */
function doorFatalReason(
  reason: string,
  code: string,
  door: Pick<FatalErrorDetails, "doorReason" | "retryable">,
): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason,
      incompatibleMethods: null,
      upgradeGuidance: null,
      ...door,
    },
  };
}

let clearIntervalSpy: MockInstance;

// A person no earlier case used: the process-scope judge of a sign-in is kept per person.
let caseUserId = "";
let storedCredentialsUserId = "";
// Set to make the next read of the stored sign-in the last one that names this
// account: a second CLI process replaces it right after that read.
let accountChangesAfterNextRead = false;
function storedAccountRead(): string {
  const read = storedCredentialsUserId;
  if (accountChangesAfterNextRead) {
    accountChangesAfterNextRead = false;
    storedCredentialsUserId = nextCasePerson().userId;
  }
  return read;
}

beforeEach(() => {
  caseUserId = nextCasePerson().userId;
  storedCredentialsUserId = caseUserId;
  accountChangesAfterNextRead = false;
  mocks.callOrder = [];
  mocks.sessions = [];
  mocks.capturedOptions = null;
  mocks.hostTokenTable = new Map([
    [
      caseUserId,
      new Map([
        [
          "host-1",
          { token: "host-only-token", expiresAtMs: Date.now() + 3_600_000 },
        ],
      ]),
    ],
  ]);
  mocks.hostRpcMock.mockReset();
  mocks.hostTokenMintMock.mockReset();
  mocks.hostTokenMintMock.mockResolvedValue({
    kind: "ok",
    token: {
      token: "fresh-host-only-token",
      expiresAtMs: Date.now() + 3_600_000,
    },
  });
  mocks.hostTokenRecoveryResult = null;
  mocks.providedLease.current = null;
  mocks.siblingSave.signIn = null;
  mocks.adoptHold.current = null;
  mocks.gateJudged.after = null;
  mocks.onSessionCreated = null;
  mocks.methodSupportState.value = "supported";

  mocks.subscribeMock.mockClear();
  mocks.clientCloseMock.mockClear();
  mocks.createMintFlowMock.mockClear();
  mocks.readHostPidMetadataMock.mockReset();
  mocks.readHostPidMetadataMock.mockResolvedValue(null);
  mocks.isValidLocalHostWebsocketUrlMock.mockClear();

  // Fully reset (not just cleared): tests queue bespoke `...Once`
  // resolutions/rejections on this one, and a leftover queued value must
  // never leak into the next test.
  mocks.mintFlowMock.mockReset();
  mocks.mintFlowMock.mockResolvedValue({ kind: "unavailable" });

  mocks.createCliCredentialsStoreMock.mockClear();
  mocks.createStoreBackedRevalidatorMock.mockClear();
  mocks.storeDisposeMock.mockClear();
  // Same hazard as `mintFlowMock`: tests set bespoke outcomes here.
  mocks.revalidateCurrentContextMock.mockReset();
  mocks.revalidateCurrentContextMock.mockResolvedValue("rotated");

  clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
});

afterEach(() => {
  clearIntervalSpy.mockRestore();
});

// Requirement 11: the client is always closed with its settle reason, and
// the endpoint poll interval is always cleared - assert this on every path.
function expectCleanTeardown(intervalClearSpy: MockInstance): void {
  expect(mocks.clientCloseMock).toHaveBeenCalledWith(
    "host-install-credential-provisioning-settled",
  );
  expect(intervalClearSpy).toHaveBeenCalled();
}

describe("provisionInstalledHostCredential", () => {
  it("opens with the host-only token and never presents the stored sign-in", async () => {
    const hostId = "host-1";
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        capturedClientOptions().onHostCredentialState(hostId, "active");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    const bearer = capturedClientOptions().bearer("host-1");
    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expect(bearer?.getBearerToken()).toBe("host-only-token");
    expect(bearer?.getBearerToken()).not.toBe("test-bearer-token");
    expect(mocks.hostTokenMintMock).not.toHaveBeenCalled();
    expectCleanTeardown(clearIntervalSpy);
  });

  it("ends after a current host names the placeholder's refusal and the recovery mint 404s, without refreshing sign-in or waiting out the bound", async () => {
    const ownershipReads: string[] = [];
    vi.stubGlobal(
      "fetch",
      async (
        input: RequestInfo | URL,
        init: RequestInit | undefined,
      ): Promise<Response> => {
        const raw =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const url = new URL(raw);
        const method = init?.method ?? "GET";
        if (url.pathname === "/api/v3/hosts" && method === "GET") {
          ownershipReads.push(url.toString());
          return new Response("missing", { status: 404 });
        }
        return new Response("unexpected", { status: 500 });
      },
    );
    const refusal = {
      code: "UNAUTHORIZED",
      reason: "current host refused the placeholder",
      doorReason: "not_admitted",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    } as const;
    try {
      mocks.hostTokenTable = new Map();
      mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
      mocks.hostTokenMintMock.mockReset();
      mocks.hostTokenMintMock
        .mockResolvedValueOnce({ kind: "not-admitted" })
        .mockResolvedValueOnce({ kind: "not-admitted" });
      mocks.onSessionCreated = (session): void => {
        setTimeout(() => {
          void (async (): Promise<void> => {
            const options = capturedClientOptions();
            // The fake replaces the client, so an empty bearer stands in for
            // the placeholder that client would have presented.
            expect(options.bearer("host-1")).toBeNull();
            await vi.waitFor(() =>
              expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1),
            );
            const revalidateRefused = options.auth?.revalidateRefused;
            if (revalidateRefused === undefined) {
              throw new Error("probe wired no refused-token recovery");
            }
            // As the real stream: the door hears the refusal, then recovery runs.
            options.door.refused(
              refusal,
              processReleasedHosts.currentInstance("host-1"),
            );
            void revalidateRefused(refusal).catch(() => undefined);
            session.emitStatus(
              "closed",
              { kind: "fatalError", signInVerdict: null, details: refusal },
              undefined,
            );
          })();
        }, 0);
      };

      const outcome = await provisionInstalledHostCredential(
        makeOptions({ deadlineMs: 30_000, progress: vi.fn() }),
      );

      expect(outcome).toEqual<HostCredentialProvisionOutcome>({
        kind: "mint-unavailable",
      });
      expect(formatCredentialProvisionNote(outcome)).toBe(
        "host authorization not confirmed (the authorization did not complete) - run `traycer host doctor` to see how to fix it",
      );
      expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(2);
      expect(mocks.hostTokenMintMock).toHaveBeenCalledWith(
        config.authnBaseUrl,
        "host-1",
        "test-bearer-token",
        expect.anything(),
      );
      expect(probeSignal().aborted).toBe(true);
      expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
      expect(ownershipReads).toEqual([]);
      expect(mocks.sessions).toHaveLength(1);
      expectCleanTeardown(clearIntervalSpy);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("provisions through a sign-in the host admitted, though a second host-only token mint begun before it answers not-admitted after it", async () => {
    const mintAnswer = createDeferred<{ readonly kind: "not-admitted" }>();
    mocks.hostTokenTable = new Map();
    // A named reason is remembered per computer for the whole process.
    mocks.readHostPidMetadataMock.mockResolvedValue({
      ...localHostMetadata(),
      hostId: "host-named-reason",
    });
    mocks.hostTokenMintMock.mockReset();
    mocks.hostTokenMintMock
      .mockResolvedValueOnce({ kind: "not-admitted" })
      .mockReturnValueOnce(mintAnswer.promise)
      .mockResolvedValue({ kind: "not-admitted" });
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          // The first mint answers not-admitted while no sign-in can follow
          // yet: the run goes on past it.
          expect(options.bearer("host-named-reason")).toBeNull();
          await vi.waitFor(() =>
            expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1),
          );
          // Sequences this script, not the code: the first mint's answer is
          // already resolved, and the reason must be named after the token
          // source has recorded it. Nothing observable marks that point, and an
          // ask made before it would only join the running mint.
          await sleep(0);
          // The host then names a reason and invites the sign-in. The next ask
          // starts a second mint, and the host admits the sign-in before it
          // answers.
          nameReason("host-named-reason");
          expect(options.bearer("host-named-reason")).toBeNull();
          await vi.waitFor(() =>
            expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(2),
          );
          options.door.admitted(
            processReleasedHosts.currentInstance("host-named-reason"),
          );
          mintAnswer.resolve({ kind: "not-admitted" });
          // One mint runs at a time per host: an ask starts another only once
          // the second mint's answer has been recorded, so it is the awaited
          // point at which the run has reacted to it.
          await vi.waitFor(() => {
            options.bearer("host-named-reason");
            expect(mocks.hostTokenMintMock.mock.calls.length).toBeGreaterThan(
              2,
            );
          });
          options.onHostCredentialState("host-named-reason", "active");
        })();
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expectCleanTeardown(clearIntervalSpy);
  });

  it("provisions through a sign-in a released host admitted, though the host-only token's mint answers not-admitted after the admission and again on the next ask", async () => {
    const mintAnswer = createDeferred<{ readonly kind: "not-admitted" }>();
    mocks.hostTokenTable = new Map();
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.hostTokenMintMock.mockReset();
    mocks.hostTokenMintMock
      .mockReturnValueOnce(mintAnswer.promise)
      .mockResolvedValue({ kind: "not-admitted" });
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          // No token yet: the dial goes with the mint running beside it.
          expect(options.bearer("host-1")).toBeNull();
          await vi.waitFor(() =>
            expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1),
          );
          // The host admits the sign-in, and authn then says it has no row:
          // for the mint begun before the admission, and for the next ask.
          // Neither ends the run, which the host's own answer settles.
          options.door.admitted(processReleasedHosts.currentInstance("host-1"));
          mintAnswer.resolve({ kind: "not-admitted" });
          // One mint runs at a time per host: each ask below starts the next
          // mint only once the previous answer has been recorded, so the count
          // is the awaited point at which the run has reacted to it.
          await vi.waitFor(() => {
            expect(options.bearer("host-1")).toBeNull();
            expect(mocks.hostTokenMintMock.mock.calls.length).toBeGreaterThan(
              1,
            );
          });
          await vi.waitFor(() => {
            expect(options.bearer("host-1")).toBeNull();
            expect(mocks.hostTokenMintMock.mock.calls.length).toBeGreaterThan(
              2,
            );
          });
          options.onHostCredentialState("host-1", "active");
        })();
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expectCleanTeardown(clearIntervalSpy);
  });

  it("presents each socket the host-only token of the host it was selected for, though the endpoint poll has moved to another host", async () => {
    const hostA = "host-selected-a";
    const hostB = "host-polled-b";
    const held = (token: string) => ({
      token,
      expiresAtMs: Date.now() + 3_600_000,
    });
    mocks.hostTokenTable = new Map([
      [
        caseUserId,
        new Map([
          [hostA, held("token-for-a")],
          [hostB, held("token-for-b")],
        ]),
      ],
    ]);
    mocks.readHostPidMetadataMock.mockResolvedValue({
      ...localHostMetadata(),
      hostId: hostA,
    });
    const presented: { a: string | null; b: string | null } = {
      a: null,
      b: null,
    };
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          // A dial to host A is waiting; the poll now reads host B's pid file.
          // The test goes on at the poll's second read of it: an event, not a time budget.
          const secondRead = createDeferred<void>();
          let readsOfB = 0;
          mocks.readHostPidMetadataMock.mockImplementation(async () => {
            readsOfB += 1;
            if (readsOfB === 2) secondRead.resolve();
            return { ...localHostMetadata(), hostId: hostB };
          });
          await secondRead.promise;
          // The poll reads again only after its previous read is recorded, so
          // the second read after the change proves the first was.
          presented.a = options.bearer(hostA)?.getBearerToken() ?? null;
          presented.b = options.bearer(hostB)?.getBearerToken() ?? null;
          options.onHostCredentialState(hostA, "active");
        })();
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expect(presented).toEqual({ a: "token-for-a", b: "token-for-b" });
  });

  it("credits an admitted open to the host its socket was selected for, so the polled host's first mint refusal still ends the run", async () => {
    const hostA = "host-admitted-a";
    const hostB = "host-refused-b";
    const mintAnswer = createDeferred<{ readonly kind: "not-admitted" }>();
    mocks.hostTokenTable = new Map();
    mocks.readHostPidMetadataMock.mockResolvedValue({
      ...localHostMetadata(),
      hostId: hostB,
    });
    mocks.hostTokenMintMock.mockReset();
    mocks.hostTokenMintMock.mockReturnValueOnce(mintAnswer.promise);
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          // Host B's mint starts with its first ask, and B names a reason.
          options.bearer(hostB);
          await vi.waitFor(() =>
            expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1),
          );
          nameReason(hostB);
          // A socket selected for host A is admitted while the poll reads B,
          // and B's mint then answers that authn has no row for it.
          options.door.admitted(processReleasedHosts.currentInstance(hostA));
          mintAnswer.resolve({ kind: "not-admitted" });
        })();
      }, 0);
    };

    const startedAt = Date.now();
    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });

  it.each([
    {
      name: "a version refusal",
      code: "INCOMPATIBLE",
      door: {},
      expected: { kind: "unsupported" } as HostCredentialProvisionOutcome,
    },
    {
      name: "a team admission refusal that names the door's reason, as a current host's does",
      code: "TEAM_MEMBERSHIP_REQUIRED",
      door: { doorReason: "membership_removed", retryable: false },
      expected: { kind: "not-a-member" } as HostCredentialProvisionOutcome,
    },
    {
      name: "a team admission refusal with no door reason, as an older host's is",
      code: "TEAM_MEMBERSHIP_REQUIRED",
      door: {},
      expected: {
        kind: "error",
        message: NOT_A_MEMBER_MESSAGE,
      } as HostCredentialProvisionOutcome,
    },
  ] as const)(
    "reports $name ahead of a first host-token mint refused as not admitted",
    async ({ code, door, expected }) => {
      const ownershipReads: string[] = [];
      vi.stubGlobal(
        "fetch",
        async (
          input: RequestInfo | URL,
          init: RequestInit | undefined,
        ): Promise<Response> => {
          const raw =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          const url = new URL(raw);
          if (
            url.pathname === "/api/v3/hosts" &&
            (init?.method ?? "GET") === "GET"
          ) {
            ownershipReads.push(url.toString());
            return new Response("missing", { status: 404 });
          }
          return new Response("unexpected", { status: 500 });
        },
      );
      try {
        mocks.hostTokenTable = new Map();
        mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
        mocks.hostTokenMintMock.mockReset();
        mocks.hostTokenMintMock.mockResolvedValue({ kind: "not-admitted" });
        mocks.onSessionCreated = (session): void => {
          setTimeout(() => {
            void (async (): Promise<void> => {
              // The fake replaces the client, so reading the bearer stands in
              // for the open that asks for the host-only token.
              expect(capturedClientOptions().bearer("host-1")).toBeNull();
              await vi.waitFor(() =>
                expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1),
              );
              // The sign-in's allowance is read once the mint is refused.
              session.emitStatus(
                "closed",
                doorFatalReason("the host named the cause", code, door),
                null,
              );
            })();
          }, 0);
        };

        const outcome = await provisionInstalledHostCredential(
          makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
        );

        expect(outcome).toEqual(expected);
        expect(ownershipReads).toEqual([]);
        expect(mocks.sessions).toHaveLength(1);
        expectCleanTeardown(clearIntervalSpy);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("recovers one refused host token with one fresh token and one more open", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    const refusal = {
      code: "UNAUTHORIZED",
      reason: "host refused the token",
      incompatibleMethods: null,
      upgradeGuidance: null,
      doorReason: "token_expired",
    } as const;
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        const auth = options.auth;
        if (auth === null)
          throw new Error("probe wired no host-token recovery");
        const revalidateRefused = auth.revalidateRefused;
        if (revalidateRefused === undefined) {
          throw new Error("probe wired no refused-token recovery");
        }
        options.door.refused(
          refusal,
          processReleasedHosts.currentInstance("host-1"),
        );
        const recovery = revalidateRefused(refusal);
        void recovery.then(
          (result) => {
            mocks.hostTokenRecoveryResult = result;
            options.bearer("host-1");
            options.onHostCredentialState("host-1", "active");
            return result;
          },
          () => undefined,
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1);
    expect(mocks.hostTokenRecoveryResult).toBe("rotated");
    expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
    expect(capturedClientOptions().bearer("host-1")?.getBearerToken()).toBe(
      "fresh-host-only-token",
    );
    expectCleanTeardown(clearIntervalSpy);
  });

  it("asks authn for no mint of host A when host B's token is refused after A's was", async () => {
    const hostA = "host-recovered-a";
    const hostB = "host-refused-later-b";
    mocks.readHostPidMetadataMock.mockResolvedValue({
      ...localHostMetadata(),
      hostId: hostA,
    });
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          const revalidateRefused = options.auth?.revalidateRefused;
          if (revalidateRefused === undefined) {
            throw new Error("probe wired no refused-token recovery");
          }
          const refusedA = { ...TOKEN_EXPIRED_REFUSAL };
          options.door.refused(
            refusedA,
            processReleasedHosts.currentInstance(hostA),
          );
          await revalidateRefused(refusedA);
          const refusedB = { ...TOKEN_EXPIRED_REFUSAL };
          options.door.refused(
            refusedB,
            processReleasedHosts.currentInstance(hostB),
          );
          await revalidateRefused(refusedB);
          options.onHostCredentialState(hostA, "active");
        })();
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expect(mocks.hostTokenMintMock.mock.calls.map((call) => call[1])).toEqual([
      hostA,
      hostB,
    ]);
  });

  it("ends nothing when the poll reads a replacement while a refused token's recovery awaits and the recovery is then refused", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    const answer = createDeferred<{ readonly kind: "not-admitted" }>();
    mocks.hostTokenMintMock.mockReset();
    mocks.hostTokenMintMock.mockReturnValueOnce(answer.promise);
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          const revalidateRefused = options.auth?.revalidateRefused;
          if (revalidateRefused === undefined) {
            throw new Error("probe wired no refused-token recovery");
          }
          const refusal = { ...TOKEN_EXPIRED_REFUSAL };
          options.door.refused(
            refusal,
            processReleasedHosts.currentInstance("host-1"),
          );
          const recovery = revalidateRefused(refusal);
          await vi.waitFor(() =>
            expect(
              mocks.hostTokenMintMock.mock.calls.map((call) => call[1]),
            ).toEqual(["host-1"]),
          );
          // The poll now reads a replacement process at the same host id.
          const readsBefore = mocks.readHostPidMetadataMock.mock.calls.length;
          mocks.readHostPidMetadataMock.mockResolvedValue({
            ...localHostMetadata(),
            startedAt: "2026-11-15T01:00:00.000Z",
          });
          await vi.waitFor(() =>
            expect(
              mocks.readHostPidMetadataMock.mock.calls.length,
            ).toBeGreaterThanOrEqual(readsBefore + 2),
          );
          // The poll reads again only after its previous read is recorded, so
          // the second read after the change proves the first was.
          answer.resolve({ kind: "not-admitted" });
          mocks.hostTokenRecoveryResult = await recovery;
          options.onHostCredentialState("host-1", "active");
        })();
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    // The verdict belongs to the process that refused: the stream redials on its backoff.
    expect(mocks.hostTokenRecoveryResult).toBe("network-error");
    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
  });

  it("keeps the process whose ack is pending current when a later poll reads a PID row whose URL is rejected", async () => {
    const hostId = "host-pid-row-rejected";
    const rowA: HostPidMetadata = { ...localHostMetadata(), hostId };
    const rowB: HostPidMetadata = {
      ...rowA,
      pid: rowA.pid + 1,
      startedAt: "2026-11-15T01:00:00.000Z",
      websocketUrl: "ws://not-loopback.example/rpc",
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(rowA);
    mocks.isValidLocalHostWebsocketUrlMock.mockImplementation(
      (url: string): boolean => url === rowA.websocketUrl,
    );
    const readOfRowB = createDeferred<void>();
    let instanceA: HostInstance | null = null;
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          instanceA = processReleasedHosts.currentInstance(hostId);
          // A's ack is pending: the poll now reads B under the same host id,
          // and the poll after that proves B's read was recorded.
          let readsOfRowB = 0;
          mocks.readHostPidMetadataMock.mockImplementation(async () => {
            readsOfRowB += 1;
            if (readsOfRowB === 2) readOfRowB.resolve();
            return rowB;
          });
          await readOfRowB.promise;
          options.onHostCredentialState(hostId, "active");
        })();
      }, 0);
    };

    try {
      const outcome = await provisionInstalledHostCredential(
        makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
      );

      if (instanceA === null) throw new Error("the probe opened no session");
      expect(processReleasedHosts.isCurrent(instanceA)).toBe(true);
      expect(outcome).toEqual<HostCredentialProvisionOutcome>({
        kind: "active",
        minted: false,
      });
    } finally {
      mocks.isValidLocalHostWebsocketUrlMock.mockImplementation(() => true);
    }
  });

  it("cancels the recovery's fresh-token mint with the probe", async () => {
    const pendingMint = createDeferred<{
      readonly kind: "unavailable";
      readonly detail: string;
    }>();
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    // The request the mint rides on carries its own signal; it is aborted when
    // the probe's cancel reaches it, not before.
    const mintRequest: {
      signal: AbortSignal | null;
      abortedAtMint: boolean | null;
    } = { signal: null, abortedAtMint: null };
    mocks.hostTokenMintMock.mockImplementationOnce(
      (_request: unknown, _a: unknown, _b: unknown, signal: AbortSignal) => {
        mintRequest.signal = signal;
        mintRequest.abortedAtMint = signal.aborted;
        return pendingMint.promise;
      },
    );
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        const revalidateRefused = options.auth?.revalidateRefused;
        if (revalidateRefused === undefined) {
          throw new Error("probe wired no refused-token recovery");
        }
        options.door.refused(
          TOKEN_EXPIRED_REFUSAL,
          processReleasedHosts.currentInstance("host-1"),
        );
        void revalidateRefused(TOKEN_EXPIRED_REFUSAL).catch(() => undefined);
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 300, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1);
    expect(mintRequest.abortedAtMint).toBe(false);
    expect(mintRequest.signal?.aborted).toBe(true);
    expect(probeSignal().aborted).toBe(true);
    pendingMint.resolve({ kind: "unavailable", detail: "cancelled" });
  });

  it.each([
    {
      name: "a second refusal with no admitted open between is final",
      admit: false,
      second: "rejected",
      mints: 1,
    },
    {
      name: "an admitted open between earns the one fresh token again",
      admit: true,
      second: "rotated",
      mints: 2,
    },
  ] as const)("$name", async ({ admit, second, mints }) => {
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    const results: string[] = [];
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          const revalidateRefused = options.auth?.revalidateRefused;
          if (revalidateRefused === undefined) {
            throw new Error("probe wired no refused-token recovery");
          }
          options.door.refused(
            TOKEN_EXPIRED_REFUSAL,
            processReleasedHosts.currentInstance("host-1"),
          );
          results.push(await revalidateRefused(TOKEN_EXPIRED_REFUSAL));
          if (admit)
            options.door.admitted(
              processReleasedHosts.currentInstance("host-1"),
            );
          options.door.refused(
            TOKEN_EXPIRED_REFUSAL,
            processReleasedHosts.currentInstance("host-1"),
          );
          results.push(await revalidateRefused(TOKEN_EXPIRED_REFUSAL));
          options.onHostCredentialState("host-1", "active");
        })();
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expect(results).toEqual(["rotated", second]);
    expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(mints);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("reports active with minted:false when the host already holds a credential, and probes with the exact subscribe params", async () => {
    const hostId = "host-1";
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        capturedClientOptions().onHostCredentialState(hostId, "active");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    // Those exact params are validated by the protocol schema - a drift
    // here breaks the probe silently.
    expect(mocks.subscribeMock).toHaveBeenCalledTimes(1);
    expect(mocks.subscribeMock).toHaveBeenCalledWith(
      "host.notifications.subscribe",
      { filter: "unread", initialLimit: 1 },
    );
    expect(mocks.sessions).toHaveLength(1);
    expect(mocks.sessions[0].close).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  it.each([
    {
      description: "confirms the current claimant's invited active ack",
      accountChange: null,
      expected: { kind: "active", minted: false },
    },
    {
      description:
        "rejects claim confirmation after the stored sign-in changes",
      accountChange: "before-ack",
      expected: { kind: "unauthorized" },
    },
    {
      description:
        "rejects claim confirmation when the stored sign-in changes while the process is read",
      accountChange: "while-process-read",
      expected: { kind: "unauthorized" },
    },
  ] satisfies Array<{
    description: string;
    accountChange: "before-ack" | "while-process-read" | null;
    expected: HostCredentialProvisionOutcome;
  }>)("$description", async ({ accountChange, expected }) => {
    const hostId = "host-claim-ack-provenance";
    const releasedTeamProcess: HostPidMetadata = {
      ...localHostMetadata(),
      hostId,
      websocketUrl: "ws://127.0.0.1:9/reused/rpc",
      startedAt: "2026-11-15T00:00:00.000Z",
    };
    const differentHostProcess: HostPidMetadata = {
      ...releasedTeamProcess,
      hostId: "other-host",
      pid: releasedTeamProcess.pid + 1,
    };
    const firstClaimantProcess: HostPidMetadata = {
      ...releasedTeamProcess,
      pid: releasedTeamProcess.pid + 2,
      startedAt: "2026-11-15T00:00:01.000Z",
    };
    const currentClaimantProcess: HostPidMetadata = {
      ...releasedTeamProcess,
      pid: releasedTeamProcess.pid + 3,
      startedAt: "2026-11-15T00:00:02.000Z",
    };
    const releasedEndpoint: HostTransportEndpoint = {
      hostId,
      websocketUrl: releasedTeamProcess.websocketUrl,
    };
    const differentHostRead = createDeferred<void>();
    const releaseDifferentHostRead = createDeferred<HostPidMetadata | null>();
    const firstClaimantRead = createDeferred<void>();
    const releaseFirstClaimantRead = createDeferred<HostPidMetadata | null>();
    const supersededRead = createDeferred<void>();
    const releaseSupersededRead = createDeferred<HostPidMetadata | null>();
    const sequenceDone = createDeferred<void>();
    const scriptFailure: { current: unknown | null } = { current: null };
    let metadataRead = 0;
    mocks.readHostPidMetadataMock.mockImplementation(() => {
      metadataRead += 1;
      if (metadataRead === 1) return Promise.resolve(releasedTeamProcess);
      if (metadataRead === 2) {
        differentHostRead.resolve();
        return releaseDifferentHostRead.promise;
      }
      if (metadataRead === 3) {
        firstClaimantRead.resolve();
        return releaseFirstClaimantRead.promise;
      }
      if (metadataRead === 4) {
        supersededRead.resolve();
        return releaseSupersededRead.promise;
      }
      return Promise.resolve(currentClaimantProcess);
    });
    mocks.hostTokenTable = new Map([
      [
        caseUserId,
        new Map([
          [
            hostId,
            {
              token: "claim-host-only-token",
              expiresAtMs: Date.now() + 3_600_000,
            },
          ],
        ]),
      ],
    ]);

    const deliveredStates: HostCredentialState[] = [];
    const invitedOwners: Array<HostInstance | null> = [];
    const rejectedEndpoints: Array<HostTransportEndpoint | null> = [];
    const deliver = (
      options: CapturedStreamClientOptions,
      state: HostCredentialState,
      invitedOwner: HostInstance | null,
    ): void => {
      deliveredStates.push(state);
      invitedOwners.push(invitedOwner);
      const invitation = options.releasedSignOn?.ownerInvitation;
      if (invitation === undefined)
        throw new Error("claim did not require an owner invitation");
      invitation.onCredentialState(hostId, state, invitedOwner);
    };
    let firstClaimantOwner: HostInstance | null = null;
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedProbeOptions();
        void (async (): Promise<void> => {
          if (lapIndex === 1) {
            rejectedEndpoints.push(options.endpoint());
            await differentHostRead.promise;
            releaseDifferentHostRead.resolve(differentHostProcess);
            await firstClaimantRead.promise;
            rejectedEndpoints.push(options.endpoint());
            releaseFirstClaimantRead.resolve(firstClaimantProcess);
            await vi.waitFor(() =>
              expect(options.endpoint()).toEqual(releasedEndpoint),
            );
            firstClaimantOwner = processReleasedHosts.currentInstance(hostId);
            expect(options.userId).toBe(caseUserId);
            expect(options.bearer(hostId)).toBeNull();
            expect(options.auth).toBeNull();
            expect(options.hostCredentialMint).toBeNull();
            deliver(options, "active", null);
            return;
          }
          if (lapIndex === 2) {
            const previousOwner = firstClaimantOwner;
            if (previousOwner === null)
              throw new Error("no first claimant process");
            // The transport still knows this instance when the ack arrives.
            // Re-reading pid.json must keep the ack from winning.
            deliver(options, "active", previousOwner);
            await supersededRead.promise;
            releaseSupersededRead.resolve(currentClaimantProcess);
            return;
          }
          await vi.waitFor(() =>
            expect(processReleasedHosts.currentInstance(hostId).observed).toBe(
              `${currentClaimantProcess.pid}\u0000${currentClaimantProcess.startedAt}`,
            ),
          );
          const invited = processReleasedHosts.currentInstance(hostId);
          if (lapIndex === 4 && accountChange === "before-ack") {
            // A second CLI process can replace the stored account while this
            // claimant process and its owner-invited ACK are still current.
            storedCredentialsUserId = nextCasePerson().userId;
          }
          if (lapIndex === 4 && accountChange === "while-process-read")
            accountChangesAfterNextRead = true;
          deliver(options, lapIndex === 3 ? "missing" : "active", invited);
          if (lapIndex === 4) sequenceDone.resolve();
        })().catch((error: unknown) => {
          scriptFailure.current = error;
          releaseDifferentHostRead.resolve(differentHostProcess);
          releaseFirstClaimantRead.resolve(firstClaimantProcess);
          releaseSupersededRead.resolve(currentClaimantProcess);
          sequenceDone.resolve();
        });
      }, 0);
    };

    const result = provisionInstalledHostCredential(
      makeOptions({
        deadlineMs: 5_000,
        progress: vi.fn(),
        afterClaim: {
          endpoint: releasedEndpoint,
          beforeRelease: releasedTeamProcess,
          allowCurrentProcess: false,
          claimantUserId: caseUserId,
          endedGeneration: 1,
        },
      }),
    );
    await Promise.race([sequenceDone.promise, result]);
    const outcome = await result;

    expect(scriptFailure.current).toBeNull();
    expect(rejectedEndpoints).toEqual([null, null]);
    expect(deliveredStates).toEqual(["active", "active", "missing", "active"]);
    expect(invitedOwners).toEqual([
      null,
      firstClaimantOwner,
      processReleasedHosts.currentInstance(hostId),
      processReleasedHosts.currentInstance(hostId),
    ]);
    expect(invitedOwners[1]).not.toBe(invitedOwners[2]);
    expect(mocks.hostTokenMintMock).not.toHaveBeenCalled();
    expect(mocks.createMintFlowMock).not.toHaveBeenCalled();
    expect(mocks.sessions).toHaveLength(4);
    expect(outcome).toEqual(expected);
    expectCleanTeardown(clearIntervalSpy);
  });

  describe("a repeat claim confirming the process that already runs", () => {
    /**
     * The probe over one running process that acks `active` on its owner
     * invitation every lap, as a personal host does for its owner.
     */
    function confirmRunningProcess(
      deadlineMs: number,
      endedGeneration: number | null,
    ): Promise<HostCredentialProvisionOutcome> {
      const running = localHostMetadata();
      mocks.readHostPidMetadataMock.mockResolvedValue(running);
      mocks.onSessionCreated = (): void => {
        setTimeout(() => {
          const invitation =
            capturedProbeOptions().releasedSignOn?.ownerInvitation;
          if (invitation === undefined)
            throw new Error("claim did not require an owner invitation");
          invitation.onCredentialState(
            running.hostId,
            "active",
            processReleasedHosts.currentInstance(running.hostId),
          );
        }, 0);
      };
      return provisionInstalledHostCredential(
        makeOptions({
          deadlineMs,
          afterClaim: {
            endpoint: {
              hostId: running.hostId,
              websocketUrl: running.websocketUrl,
            },
            beforeRelease: running,
            allowCurrentProcess: true,
            claimantUserId: caseUserId,
            endedGeneration,
          },
        }),
      );
    }

    function personalBinding(sharingGeneration: number | null) {
      return {
        hostId: "host-1",
        environment: {
          environmentId: "environment-personal",
          ownerKind: "user",
          ownerId: caseUserId,
          roomId: "room-personal",
          label: "Personal",
        },
        explicit: false,
        enrolledByUserId: null,
        canUnbind: false,
        sharingGeneration,
      };
    }

    it.each([
      { names: "no generation", bindingGeneration: null, endedGeneration: 4 },
      {
        names: "the generation after the one the claim ended",
        bindingGeneration: 5,
        endedGeneration: 4,
      },
      {
        names: "a generation, for a claim that could name none",
        bindingGeneration: 3,
        endedGeneration: null,
      },
    ])(
      "reports active once the process answers with the claimant's own personal binding, which names $names",
      async ({ bindingGeneration, endedGeneration }) => {
        mocks.hostRpcMock.mockResolvedValue(personalBinding(bindingGeneration));

        const outcome = await confirmRunningProcess(5_000, endedGeneration);

        expect(outcome).toEqual({ kind: "active", minted: false });
        expect(mocks.hostRpcMock).toHaveBeenCalledExactlyOnceWith(
          "environment.host.read",
          {},
          { hostId: "host-1", websocketUrl: localHostMetadata().websocketUrl },
          makeOptions({}).auth,
          expect.objectContaining({ responseTimeoutMs: 2_000 }),
        );
        expectCleanTeardown(clearIntervalSpy);
      },
    );

    it("never reports active for a process that answers with the claimant's personal binding from an earlier tenure", async () => {
      mocks.hostRpcMock.mockResolvedValue(personalBinding(3));

      const outcome = await confirmRunningProcess(400, 4);

      expect(outcome).toEqual({ kind: "mint-unavailable" });
      expect(mocks.hostRpcMock).toHaveBeenCalled();
      expectCleanTeardown(clearIntervalSpy);
    });

    it("never reports active for a process that answers with a team's binding", async () => {
      mocks.hostRpcMock.mockResolvedValue({
        hostId: "host-1",
        environment: {
          environmentId: "environment-acme",
          ownerKind: "organization",
          ownerId: "team-acme",
          roomId: "room-acme",
          label: "Acme",
        },
        explicit: true,
        enrolledByUserId: caseUserId,
        canUnbind: true,
        sharingGeneration: 2,
      });

      const outcome = await confirmRunningProcess(400, null);

      expect(outcome).toEqual({ kind: "mint-unavailable" });
      expect(mocks.hostRpcMock).toHaveBeenCalled();
      expectCleanTeardown(clearIntervalSpy);
    });

    it("gives a binding read the process never answers no longer than is left of the deadline, and ends mint-unavailable", async () => {
      const deadlineMs = 400;
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
      // What each binding read was allowed: its abort timer and its response cap.
      const allowed: (readonly [unknown, number | undefined])[] = [];
      mocks.hostRpcMock.mockImplementation(
        (
          _method: string,
          _params: unknown,
          _endpoint: unknown,
          _auth: unknown,
          dispatch: {
            readonly signal: AbortSignal;
            readonly responseTimeoutMs?: number;
          },
        ) => {
          // The read's own timer is the last one armed before it is sent.
          allowed.push([
            timeoutSpy.mock.calls.at(-1)?.[0],
            dispatch.responseTimeoutMs,
          ]);
          // Settles only as the transport does for a call whose signal aborts.
          return new Promise<never>((_resolve, reject) => {
            dispatch.signal.addEventListener(
              "abort",
              () => {
                reject(dispatch.signal.reason);
              },
              { once: true },
            );
          });
        },
      );

      try {
        const outcome = await confirmRunningProcess(deadlineMs, null);

        expect(outcome).toEqual({ kind: "mint-unavailable" });
        expect(allowed).toHaveLength(1);
        const [[abortAfterMs, responseTimeoutMs]] = allowed;
        expect(abortAfterMs).toBeGreaterThan(0);
        expect(abortAfterMs).toBeLessThanOrEqual(deadlineMs);
        expect(responseTimeoutMs).toBe(abortAfterMs);
        expectCleanTeardown(clearIntervalSpy);
      } finally {
        timeoutSpy.mockRestore();
      }
    }, 3_000);
  });

  it("reports team-unavailable without invoking a personal credential mint", async () => {
    const hostId = "host-1";
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        capturedClientOptions().onHostCredentialState(
          hostId,
          "team-unavailable",
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "team-unavailable",
    });
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expect(mocks.sessions).toHaveLength(1);
    expect(mocks.sessions[0].close).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  // A team host's "cannot admit now" carries the same door reason under a
  // membership code that would otherwise end the lap at once.
  it.each(["UNAUTHORIZED", "TEAM_MEMBERSHIP_UNAVAILABLE"])(
    "keeps retrying a %s door refusal that carries not_admitted until the host answers",
    async (code) => {
      mocks.onSessionCreated = (session): void => {
        setTimeout(() => {
          session.emitStatus("open", null, null);
          session.emitStatus("reconnecting", null, {
            code,
            reason: "host has not admitted this session yet",
            incompatibleMethods: null,
            upgradeGuidance: null,
            doorReason: "not_admitted",
          });
          capturedClientOptions().onHostCredentialState("host-1", "active");
        }, 0);
      };

      const outcome = await provisionInstalledHostCredential(
        makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
      );

      expect(outcome).toEqual<HostCredentialProvisionOutcome>({
        kind: "active",
        minted: false,
      });
      expect(mocks.sessions).toHaveLength(1);
      expectCleanTeardown(clearIntervalSpy);
    },
  );

  it("ends the lap immediately for a team-membership retry cause without a door reason", async () => {
    mocks.onSessionCreated = (session): void => {
      setTimeout(() => {
        session.emitStatus("reconnecting", null, {
          code: "TEAM_MEMBERSHIP_REQUIRED",
          reason: "team membership required",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: undefined,
        });
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "error",
      message: NOT_A_MEMBER_MESSAGE,
    });
    expect(mocks.sessions).toHaveLength(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("the headline path, on a computer with no enrolment record of its own: mints on a missing ack and verifies active on the reconnect lap", async () => {
    const hostId = "host-1";
    const debug = vi.fn();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    mocks.mintFlowMock.mockResolvedValueOnce(provisionedOutcome());
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
          options.onHostCredentialState(hostId, "missing");
          return;
        }
        options.onHostCredentialState(hostId, "active");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({
        deadlineMs: 5_000,
        progress: vi.fn(),
        logger: { ...noopLogger, debug },
      }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: true,
    });
    expect(mocks.mintFlowMock).toHaveBeenCalledTimes(1);
    expect(mocks.mintFlowMock).toHaveBeenCalledWith({
      hostId,
      reason: "missing",
    });
    expect(mocks.subscribeMock).toHaveBeenCalledTimes(2);
    expect(mocks.subscribeMock).toHaveBeenNthCalledWith(
      1,
      "host.notifications.subscribe",
      { filter: "unread", initialLimit: 1 },
    );
    const closeMessage = "[stream] WsStreamClient closed (client=probe)";
    capturedClientOptions().onClientClosed(closeMessage);
    expect(
      debug.mock.calls.filter(([message]) => message === closeMessage),
    ).toEqual([[closeMessage, {}]]);
    expect(info).not.toHaveBeenCalled();
    expect(mocks.subscribeMock).toHaveBeenNthCalledWith(
      2,
      "host.notifications.subscribe",
      { filter: "unread", initialLimit: 1 },
    );
    expect(mocks.sessions).toHaveLength(2);
    expect(mocks.sessions[0].close).toHaveBeenCalledTimes(1);
    expect(mocks.sessions[1].close).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("closes the handoff session only AFTER the mint settles, never under the write", async () => {
    const hostId = "host-1";
    const deferredMint = createDeferred<HostCredentialMintOutcome>();
    mocks.mintFlowMock.mockReturnValueOnce(
      deferredMint.promise.then((outcome) => {
        mocks.callOrder.push("mint-settled");
        return outcome;
      }),
    );
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
          options.onHostCredentialState(hostId, "missing");
          return;
        }
        options.onHostCredentialState(hostId, "active");
      }, 0);
    };

    const resultPromise = provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    // Hold the mint pending for a stretch that comfortably outlasts any
    // synchronous/microtask-scale mistake: a regression that closes the
    // session immediately on the ack (instead of awaiting the mint) would
    // push "close" within a few milliseconds, long before this fires.
    await sleep(100);
    deferredMint.resolve(provisionedOutcome());

    const outcome = await resultPromise;

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: true,
    });
    // "mint-settled" first (lap 1's handoff), then two closes: lap 1's
    // handoff session (after the drain) and lap 2's verify session (on the
    // active ack). Order is the whole point of this test.
    expect(mocks.callOrder).toEqual(["mint-settled", "close", "close"]);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("reports mint-unavailable when the mint flow resolves unavailable, and still closes the session", async () => {
    const hostId = "host-1";
    mocks.mintFlowMock.mockResolvedValueOnce({ kind: "unavailable" });
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        void options
          .hostCredentialMint({
            hostId,
            reason: "missing",
          })
          .then(
            () => undefined,
            () => undefined,
          );
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    // A failed mint is NOT terminal: the same `unavailable` covers the 409
    // supersede, so the probe keeps verifying and only reports the failure
    // once no ack ever said `active`. Every session it opened is closed.
    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(mocks.sessions.length).toBeGreaterThan(1);
    for (const session of mocks.sessions) {
      expect(session.close).toHaveBeenCalledTimes(1);
    }
    expectCleanTeardown(clearIntervalSpy);
  });

  it("a superseded mint still verifies: the winner's credential lands as active, not as a failure", async () => {
    // The regression this guards: `createCliHostCredentialMintFlow` maps the
    // 409 supersede onto `unavailable`, and treating that as terminal made an
    // ordinary concurrent GUI/monitor mint print a false "not provisioned"
    // warning on an install that in fact ended fully credentialed.
    const hostId = "host-1";
    mocks.mintFlowMock.mockResolvedValueOnce({ kind: "unavailable" });
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
          options.onHostCredentialState(hostId, "missing");
          return;
        }
        // The winner's credential arrived while we were losing the race.
        options.onHostCredentialState(hostId, "active");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    // `minted: false` - the host is credentialed, but not by us, so the
    // caller stays quiet instead of claiming the provisioning.
    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: false,
    });
    expect(mocks.sessions).toHaveLength(2);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("bounds the mint await by the remaining deadline instead of the mint's own timeout", async () => {
    // The regression this guards: an unbounded `await` on the mint let a host
    // that acked `missing` near the end of the budget push `host install`
    // roughly the mint's full HTTP timeout past the advertised deadline.
    // `settleMint` is a pure pacing bound now - it abandons the WAIT, never
    // the bookkeeping - so a mint that is still unsettled when the deadline
    // fires is neither provisioned nor definitively failed: `settledOutcome`
    // only claims `not-adopted` for a mint that definitively PROVISIONED
    // (`mintProvisioned`), so an invoked-but-unsettled mint reports
    // `mint-unavailable` instead - "the handoff did not complete" is all
    // that is known, not an adoption failure the host can be blamed for.
    const hostId = "host-1";
    // Never settles - only the deadline can end this.
    mocks.mintFlowMock.mockReturnValueOnce(
      new Promise<HostCredentialMintOutcome>(() => {}),
    );
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        void options
          .hostCredentialMint({
            hostId,
            reason: "missing",
          })
          .then(
            () => undefined,
            () => undefined,
          );
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 600, progress: vi.fn() }),
    );

    // Deliberately NOT a wall-clock assertion: this suite runs real timers
    // with 750ms drains, so an elapsed-time bound is a flake waiting for a
    // loaded runner. The regression is a HANG - an unbounded await on a mint
    // that never settles - and it shows up as the outcome being reached at
    // all, plus the single lap the exhausted budget allows. Under the old
    // code this test does not fail an assertion, it times out.
    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(mocks.sessions).toHaveLength(1);
    expect(mocks.sessions[0].close).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("a mint that settles provisioned only after the wait gave up still counts once a later ack verifies active", async () => {
    // `recordMintOutcome` is attached to the mint's own promise BEFORE
    // `settleMint` is ever called, so it keeps listening independent of
    // whatever `settleMint`'s pacing bound decided. A mint that took longer
    // than a short deadline would ever have waited for it (see the previous
    // test) still lands as `minted: true` once it resolves, as long as a
    // later lap is still around to observe `active`.
    const hostId = "host-1";
    const deferredMint = createDeferred<HostCredentialMintOutcome>();
    mocks.mintFlowMock.mockReturnValueOnce(deferredMint.promise);
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
          options.onHostCredentialState(hostId, "missing");
          return;
        }
        options.onHostCredentialState(hostId, "active");
      }, 0);
    };

    const resultPromise = provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    // Comfortably longer than the 600ms deadline the previous test used to
    // exhaust a tight budget entirely - this mint would have been abandoned
    // under that budget. Here the overall deadline is generous, so the late
    // settlement still lands well before it.
    await sleep(900);
    deferredMint.resolve(provisionedOutcome());

    const outcome = await resultPromise;

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: true,
    });
    expect(mocks.mintFlowMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  it("a mint that settles unavailable only after the wait gave up still reports mint-unavailable when no ack ever verifies active", async () => {
    const hostId = "host-1";
    const deferredMint = createDeferred<HostCredentialMintOutcome>();
    mocks.mintFlowMock.mockReturnValueOnce(deferredMint.promise);
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
          options.onHostCredentialState(hostId, "missing");
        }
        // Every later lap keeps acking "missing" too - adoption never
        // verifies, so the late `unavailable` is what decides the outcome.
      }, 0);
    };

    const resultPromise = provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 3_000, progress: vi.fn() }),
    );

    await sleep(900);
    deferredMint.resolve({ kind: "unavailable" });

    const outcome = await resultPromise;

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(mocks.mintFlowMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  it("reports mint-unavailable and keeps a rejected mint diagnostic at debug level", async () => {
    const hostId = "host-1";
    const diagnostic =
      "mint-flow-marker path=/private/test/credentials body=distinctive";
    const warn = vi.fn();
    const debug = vi.fn();
    mocks.mintFlowMock.mockRejectedValueOnce(new Error(diagnostic));
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        void options
          .hostCredentialMint({
            hostId,
            reason: "missing",
          })
          .then(
            () => undefined,
            () => undefined,
          );
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({
        deadlineMs: 2_000,
        progress: vi.fn(),
        logger: { ...noopLogger, warn, debug },
      }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(warn).toHaveBeenCalledWith(
      "Host credential provisioning mint flow threw",
      { kind: "error" },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(diagnostic);
    expect(JSON.stringify(debug.mock.calls)).toContain(diagnostic);
    expect(mocks.sessions.length).toBeGreaterThan(1);
    for (const session of mocks.sessions) {
      expect(session.close).toHaveBeenCalledTimes(1);
    }
    expectCleanTeardown(clearIntervalSpy);
  });

  it("keeps endpoint-poll diagnostics at debug level while the probe settles unreachable", async () => {
    // No `onSessionCreated` hook: nothing ever arrives on the session, so
    // the lap's own bound timeout is what resolves it.
    const diagnostic =
      "endpoint-poll-marker path=/private/test/credentials body=distinctive";
    const warn = vi.fn();
    const debug = vi.fn();
    mocks.readHostPidMetadataMock.mockRejectedValueOnce(new Error(diagnostic));
    const outcome = await provisionInstalledHostCredential(
      makeOptions({
        deadlineMs: 300,
        progress: vi.fn(),
        logger: { ...noopLogger, warn, debug },
      }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unreachable",
    });
    expect(formatCredentialProvisionNote(outcome)).toBe(
      "host authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it",
    );
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Host credential provisioning endpoint poll failed",
      { kind: "error" },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(diagnostic);
    expect(JSON.stringify(debug.mock.calls)).toContain(diagnostic);
    expect(mocks.sessions).toHaveLength(1);
    expect(mocks.sessions[0].close).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("reports not-adopted when the door refused with its reason and nothing was admitted before the bound passed", async () => {
    mocks.onSessionCreated = (session): void => {
      setTimeout(() => {
        session.emitStatus("reconnecting", null, {
          code: "UNAUTHORIZED",
          reason: "host has not admitted this session yet",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: "not_admitted",
        });
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 300, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "not-adopted",
    });
    expect(formatCredentialProvisionNote(outcome)).toBe(
      "host authorization not confirmed (the host did not confirm it in time) - run `traycer host doctor` to see how to fix it",
    );
    expectCleanTeardown(clearIntervalSpy);
  });

  it("ends as it did before the mark once an admitted open follows the door's refusal", async () => {
    mocks.onSessionCreated = (session): void => {
      setTimeout(() => {
        session.emitStatus("reconnecting", null, {
          code: "UNAUTHORIZED",
          reason: "host has not admitted this session yet",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: "not_admitted",
        });
        capturedClientOptions().door.admitted(
          processReleasedHosts.currentInstance("host-1"),
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 300, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unreachable",
    });
    expect(formatCredentialProvisionNote(outcome)).toBe(
      "host authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it",
    );
    expectCleanTeardown(clearIntervalSpy);
  });

  it("reports an incomplete handoff when an open never reports credential state", async () => {
    mocks.onSessionCreated = (session): void => {
      setTimeout(() => {
        session.emitStatus("open", null, null);
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      // Comfortably above SILENT_ACK_GRACE_MS (100ms) so the grace timer -
      // not the overall deadline - is what resolves the first lap.
      makeOptions({ deadlineMs: 400, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(formatCredentialProvisionNote(outcome)).toBe(
      "host authorization not confirmed (the authorization did not complete) - run `traycer host doctor` to see how to fix it",
    );
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expect(mocks.sessions.length).toBeGreaterThan(0);
    for (const session of mocks.sessions) {
      expect(session.close).toHaveBeenCalledTimes(1);
    }
    expectCleanTeardown(clearIntervalSpy);
  });

  it("confirms a silent open stays incomplete after repeated opens", async () => {
    // Regression guard on the lap-cap removal. Running verification to the
    // deadline is right for a question whose answer can still change - has
    // the host adopted the credential yet - but a connection that opens
    // without the ack ever carrying a state is a property of the host's
    // BUILD. Re-dialing cannot change it, so burning the budget on it would
    // leave `host install` sitting for the full deadline before printing
    // that this host cannot be credentialed. The previous coverage used a
    // 400ms deadline, which is too short to tell the two apart.
    const deadlineMs = 20_000;
    mocks.onSessionCreated = (session): void => {
      setTimeout(() => {
        session.emitStatus("open", null, null);
      }, 0);
    };

    const startedAt = Date.now();
    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs, progress: vi.fn() }),
    );
    const elapsedMs = Date.now() - startedAt;

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    // SILENT_OPEN_CONFIRMATIONS laps, each a grace window plus its pacing -
    // nowhere near the budget.
    expect(mocks.sessions).toHaveLength(3);
    expect(elapsedMs).toBeLessThan(deadlineMs / 2);
    expectCleanTeardown(clearIntervalSpy);
  }, 25_000);

  it("keeps a compatible host recovery pending and rechecks until its budget ends when the mint is withheld", async () => {
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        capturedClientOptions().onHostCredentialState("host-1", "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_200, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "recovery-pending",
    });
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expect(mocks.subscribeMock.mock.calls.length).toBeGreaterThan(1);
    expect(mocks.sessions.length).toBeGreaterThan(1);
    for (const session of mocks.sessions) {
      expect(session.close).toHaveBeenCalledTimes(1);
    }
    expectCleanTeardown(clearIntervalSpy);
  }, 8_000);

  it("recovers after three silent openings when an active acknowledgment arrives before the deadline", async () => {
    vi.useFakeTimers();
    const fakeTimerClearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const hostId = "host-1";
    mocks.onSessionCreated = (session, lapIndex): void => {
      setTimeout(() => {
        if (lapIndex === 1) {
          capturedClientOptions().onHostCredentialState(hostId, "missing");
          session.emitStatus("open", null, null);
          return;
        }
        session.emitStatus("open", null, null);
        if (lapIndex === 5)
          capturedClientOptions().onHostCredentialState(hostId, "active");
      }, 0);
    };

    try {
      const pendingOutcome = provisionInstalledHostCredential(
        makeOptions({ deadlineMs: 20_000, progress: vi.fn() }),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      const outcome = await pendingOutcome;

      expect(outcome).toEqual<HostCredentialProvisionOutcome>({
        kind: "active",
        minted: false,
      });
      expect(mocks.sessions).toHaveLength(5);
      expect(mocks.mintFlowMock).not.toHaveBeenCalled();
      expect(mocks.subscribeMock).toHaveBeenCalledTimes(5);
      for (const session of mocks.sessions) {
        expect(session.close).toHaveBeenCalledTimes(1);
      }
      expectCleanTeardown(fakeTimerClearIntervalSpy);
    } finally {
      fakeTimerClearIntervalSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("reports unsupported immediately when a state-carrying acknowledgment explicitly rejects the stream method", async () => {
    mocks.methodSupportState.value = "unsupported";
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        capturedClientOptions().onHostCredentialState("host-1", "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unsupported",
    });
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expect(mocks.subscribeMock).toHaveBeenCalledTimes(1);
    expect(mocks.sessions).toHaveLength(1);
    expect(mocks.sessions[0].close).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  // Each non-active lap drains for PUSH_DRAIN_MS (750ms) and then waits out
  // the verify backoff, so these two cases are genuinely multi-second - well
  // past the 5s default test timeout, hence the explicit ones.
  it("reports not-adopted only after spending the whole deadline, not after a fixed lap count", async () => {
    // Regression: verification used to stop after MAX_SESSIONS (4) laps,
    // which on a fast-acking host is a couple of seconds. A host that needed
    // longer to persist and advertise its credential was then told it "did
    // not adopt it in time" with most of the budget unspent - blaming it for
    // a deadline it was never actually given. The deadline is now the only
    // stop condition, so the probe must still be watching near the end of it.
    const hostId = "host-1";
    const deadlineMs = 8_000;
    mocks.mintFlowMock.mockResolvedValueOnce(provisionedOutcome());
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
        }
        // Every lap keeps acking "missing" - adoption never verifies.
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const startedAt = Date.now();
    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs, progress: vi.fn() }),
    );
    const elapsedMs = Date.now() - startedAt;

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "not-adopted",
    });
    expect(mocks.mintFlowMock).toHaveBeenCalledTimes(1);
    // The load-bearing assertion: under the old fixed cap this returned in
    // roughly 3s regardless of the budget. Allow slack for the final lap's
    // pacing, but stay far above what four laps could ever cost.
    expect(elapsedMs).toBeGreaterThan(deadlineMs - 1_500);
    // ...and it kept re-verifying rather than giving up at the old cap.
    expect(mocks.sessions.length).toBeGreaterThan(4);
    for (const session of mocks.sessions) {
      expect(session.close).toHaveBeenCalledTimes(1);
    }
    expectCleanTeardown(clearIntervalSpy);
  }, 20_000);

  it("reports active when adoption lands on a lap past the old four-lap cap", async () => {
    // The payoff of the change above: a host slow to advertise its
    // credential is now actually caught adopting it, instead of being
    // reported `not-adopted` while it was still on its way there.
    const hostId = "host-1";
    const adoptOnLap = 5;
    mocks.mintFlowMock.mockResolvedValueOnce(provisionedOutcome());
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
        }
        options.onHostCredentialState(
          hostId,
          lapIndex >= adoptOnLap ? "active" : "missing",
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 20_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "active",
      minted: true,
    });
    expect(mocks.sessions).toHaveLength(adoptOnLap);
    expectCleanTeardown(clearIntervalSpy);
  }, 25_000);

  it("does not report unreachable when the host answered but the host-token mint could not reach authn", async () => {
    // The host answers, but the host-only token mint cannot reach authn. That
    // is a failed handoff, not an unreachable host, and it does not spend the
    // stored sign-in refresh.
    // Nothing recorded that the host had answered, so the terminal fallback
    // was `unreachable` - "the host did not come up in time" - about a host
    // that replied to every dial. Reaching the reconnect revalidator at all
    // proves contact, so the truthful report is the handoff failing.
    mocks.hostTokenMintMock.mockResolvedValue({
      kind: "unavailable",
      detail: "authn unavailable",
    });
    mocks.onSessionCreated = (_session, lapIndex): void => {
      // Fire on the FIRST lap only, and bind `auth` here - synchronously,
      // while `capturedOptions` is still this test's client. Re-reading it
      // inside the timer would let a timer that outlives this probe drive
      // the NEXT test's revalidator, which is precisely what the
      // deadline-revalidation case below asserts never happens. One call is
      // all this needs: the flag it sets does not clear.
      if (lapIndex !== 1) {
        return;
      }
      const auth = capturedClientOptions().auth;
      if (auth === null) {
        throw new Error("probe wired no reconnect revalidator");
      }
      setTimeout(() => {
        // The host rejected our bearer: this is exactly the callback the
        // transport invokes on an UNAUTHORIZED close. No ack ever follows.
        void auth.revalidateForReconnect().then(
          () => undefined,
          () => undefined,
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 1_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  it("confirms a mint 401 with exactly one rotation, however many laps follow", async () => {
    // Regression: `mintUnauthorized` never clears (the 401 is a fact about
    // this run), so the confirmation branch re-fired on every later
    // non-active lap - spending a fresh single-use refresh family each time
    // and racing whatever other signed-in client holds the same one. The
    // branch asks one question ("is this sign-in dead?") whose answer cannot
    // change lap to lap, so it may rotate at most once. Now that laps run to
    // the deadline rather than stopping at four, an unlatched confirm would
    // churn credentials far more than it used to.
    const hostId = "host-1";
    mocks.mintFlowMock.mockImplementation(async () => {
      // Mirrors the real flow: it reads the sign-in to send, and authn's 401
      // then fires the hook synchronously, before the mint promise settles as
      // `unavailable`.
      capturedMintFlowOptions().bearer();
      capturedMintFlowOptions().onUnauthorized?.();
      return { kind: "unavailable" };
    });
    // A successful rotation - so `credentialRejected` stays false and the
    // probe keeps looping, which is precisely when the old code re-rotated.
    mocks.revalidateCurrentContextMock.mockResolvedValue("rotated");
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
        }
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 6_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    // Several laps ran, so an unlatched branch had every chance to re-rotate.
    expect(mocks.sessions.length).toBeGreaterThan(2);
    expect(mocks.revalidateCurrentContextMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  }, 15_000);

  it("spends no refresh confirming a mint 401 when the lease rotated to another sign-in after the mint was sent", async () => {
    // A refusal refreshes only the sign-in it was refused for. The mint was
    // sent on the sign-in the probe held; a sibling rotated the lease before
    // authn answered 401, so authn never refused the sign-in held now.
    const hostId = "host-1";
    const sentWith: Array<string | null> = [];
    const held = createDeferred<undefined>();
    mocks.mintFlowMock.mockImplementation(async () => {
      sentWith.push(capturedMintFlowOptions().bearer());
      // Only the first mint is held and refused; a later lap's is merely unavailable.
      if (sentWith.length > 1) return { kind: "unavailable" };
      await held.promise;
      // Mirrors the real flow: authn's 401 fires the hook before the mint settles.
      capturedMintFlowOptions().onUnauthorized?.();
      return { kind: "unavailable" };
    });
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        void (async (): Promise<void> => {
          const options = capturedClientOptions();
          const minting = options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
          await vi.waitFor(() => expect(sentWith.length).toBeGreaterThan(0));
          // The mint is held on the first sign-in; the lease rotates to another.
          capturedProbeLease().rotate("sibling-rotated-sign-in");
          held.resolve(undefined);
          await minting;
          options.onHostCredentialState(hostId, "missing");
        })();
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 3_000, progress: vi.fn() }),
    );

    expect(sentWith[0]).toBe("test-bearer-token");
    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  it("reports an authorization confirmation error when the host fatally closes before any mint", async () => {
    // A fatal `closed` frame proves the host answered, but it does not tell
    // the person whether the failure was temporary or account-specific.
    // Report the authorization outcome without exposing a wire close code.
    mocks.onSessionCreated = (session): void => {
      setTimeout(() => {
        session.emitStatus(
          "closed",
          fatalReason("simulated fatal close before any mint", "UNAUTHORIZED"),
          null,
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "error",
      message:
        "the host closed the connection before authorization was confirmed",
    });
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expectCleanTeardown(clearIntervalSpy);
  });

  it("keeps the authorization confirmation error when reconnect revalidation fires before the fatal close", async () => {
    // Contact via the reconnect revalidator must not change the human-facing
    // uncertainty of a fatal close.
    mocks.revalidateCurrentContextMock.mockResolvedValue("network-error");
    mocks.onSessionCreated = (session, lapIndex): void => {
      if (lapIndex !== 1) {
        return;
      }
      // Bound synchronously - see the reachability case above for why a
      // timer must not re-read the captured options.
      const auth = capturedClientOptions().auth;
      if (auth === null) {
        throw new Error("probe wired no reconnect revalidator");
      }
      setTimeout(() => {
        void auth.revalidateForReconnect().then(
          () => undefined,
          () => undefined,
        );
        session.emitStatus(
          "closed",
          fatalReason("simulated fatal close after a refresh", "INTERNAL"),
          null,
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "error",
      message:
        "the host closed the connection before authorization was confirmed",
    });
    expectCleanTeardown(clearIntervalSpy);
  });

  it("waits for an in-flight refused sign-in refresh before settling a with-budget exit", async () => {
    const deadlineMs = 5_000;
    const refresh = createDeferred<"rotated" | "rejected" | "network-error">();
    const refreshStarted = createDeferred<void>();
    const recoverySettled = createDeferred<void>();
    const events: string[] = [];
    let orchestrationError: unknown = null;

    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.hostTokenMintMock.mockResolvedValueOnce({
      kind: "sign-in-rejected",
    });
    mocks.revalidateCurrentContextMock.mockImplementationOnce(() => {
      refreshStarted.resolve(undefined);
      return refresh.promise;
    });
    mocks.onSessionCreated = (_session, lapIndex): void => {
      if (lapIndex !== 1) {
        return;
      }
      const options = capturedClientOptions();
      const auth = options.auth;
      if (auth === null) {
        throw new Error("probe wired no reconnect revalidator");
      }
      setTimeout(() => {
        const recovery = auth.revalidateForReconnect();
        void recovery.then(
          () => {
            events.push("recovery-settled");
            recoverySettled.resolve(undefined);
          },
          () => {
            events.push("recovery-rejected");
            recoverySettled.resolve(undefined);
          },
        );
        const exitAfterRefreshStarts = async (): Promise<void> => {
          await refreshStarted.promise;
          events.push("refresh-started");
          options.onHostCredentialState("host-1", "missing");
          events.push("lap-exit");
          setTimeout(() => {
            events.push("refresh-refused");
            refresh.resolve("rejected");
          }, 20);
        };
        void exitAfterRefreshStarts().catch((error: unknown) => {
          orchestrationError = error;
          recoverySettled.resolve(undefined);
        });
      }, 0);
    };

    const startedAt = Date.now();
    const command = provisionInstalledHostCredential(
      makeOptions({ deadlineMs, progress: vi.fn() }),
    );
    const observedCommand = command.then(
      (outcome) => ({ status: "resolved" as const, outcome }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const settled = await observedCommand;
    if (mocks.revalidateCurrentContextMock.mock.calls.length === 1) {
      await recoverySettled.promise;
    }
    const elapsedMs = Date.now() - startedAt;

    expect(orchestrationError).toBeNull();
    expect(settled).toEqual({
      status: "resolved",
      outcome: { kind: "unauthorized" },
    });
    expect(events.indexOf("lap-exit")).toBeLessThan(
      events.indexOf("refresh-refused"),
    );
    expect(events).toContain("recovery-settled");
    expect(elapsedMs).toBeLessThan(deadlineMs + 100);
    expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1);
    expect(mocks.revalidateCurrentContextMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  it("reports unauthorized when a fatal close follows the host-token judge refusing sign-in", async () => {
    const recoverySettled = createDeferred<void>();
    const events: string[] = [];
    let orchestrationError: unknown = null;

    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.hostTokenMintMock.mockResolvedValueOnce({
      kind: "sign-in-rejected",
    });
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.onSessionCreated = (session, lapIndex): void => {
      if (lapIndex !== 1) {
        return;
      }
      const auth = capturedClientOptions().auth;
      if (auth === null) {
        throw new Error("probe wired no reconnect revalidator");
      }
      setTimeout(() => {
        const recovery = auth.revalidateForReconnect();
        void recovery.then(
          () => {
            events.push("recovery-settled");
            session.emitStatus(
              "closed",
              fatalReason(
                "host closed after the token judge refused sign-in",
                "UNAUTHORIZED",
              ),
              null,
            );
            events.push("fatal-close");
            recoverySettled.resolve(undefined);
          },
          (error: unknown) => {
            orchestrationError = error;
            session.emitStatus(
              "closed",
              fatalReason(
                "host closed after the token judge refused sign-in",
                "UNAUTHORIZED",
              ),
              null,
            );
            events.push("fatal-close");
            recoverySettled.resolve(undefined);
          },
        );
      }, 0);
    };

    const command = provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );
    const observedCommand = command.then(
      (outcome) => ({ status: "resolved" as const, outcome }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const [settled] = await Promise.all([
      observedCommand,
      recoverySettled.promise,
    ]);

    expect(orchestrationError).toBeNull();
    expect(events).toEqual(["recovery-settled", "fatal-close"]);
    expect(settled).toEqual({
      status: "resolved",
      outcome: { kind: "unauthorized" },
    });
    expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1);
    expect(mocks.revalidateCurrentContextMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  // P6: the exit's verdict is read after an adopting read of the credentials file.
  it("does not report unauthorized when a sibling's sign-in landed after the host-token judge refused the one this lease held", async () => {
    const recoverySettled = createDeferred<void>();

    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.hostTokenMintMock.mockResolvedValueOnce({
      kind: "sign-in-rejected",
    });
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.onSessionCreated = (session, lapIndex): void => {
      if (lapIndex !== 1) {
        return;
      }
      const auth = capturedClientOptions().auth;
      if (auth === null) {
        throw new Error("probe wired no reconnect revalidator");
      }
      setTimeout(() => {
        void auth.revalidateForReconnect().then(() => {
          // The recovery has answered; another process saves a sign-in before the exit reads the file.
          mocks.siblingSave.signIn = "sibling-sign-in";
          session.emitStatus(
            "closed",
            fatalReason(
              "host closed after the token judge refused sign-in",
              "UNAUTHORIZED",
            ),
            null,
          );
          recoverySettled.resolve(undefined);
        });
      }, 0);
    };

    const [outcome] = await Promise.all([
      provisionInstalledHostCredential(
        makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
      ),
      recoverySettled.promise,
    ]);

    expect(outcome).not.toEqual<HostCredentialProvisionOutcome>({
      kind: "unauthorized",
    });
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  // P7: the confirmation's verdict is about the sign-in stored when it is read, not a latch.
  it("does not report unauthorized when a sibling's sign-in landed while the confirming rotation of the refused one was refused", async () => {
    const hostId = "host-1";
    mocks.revalidateCurrentContextMock.mockImplementation(async () => {
      // authn refuses the refresh of the sign-in this lease held; meanwhile another process saved a new one.
      mocks.providedLease.current?.rotate("sibling-sign-in");
      return "rejected" as const;
    });
    mocks.mintFlowMock.mockImplementationOnce(
      async (): Promise<HostCredentialMintOutcome> => {
        const options = capturedMintFlowOptions();
        options.bearer();
        if (options.onUnauthorized !== null) {
          options.onUnauthorized();
        }
        return { kind: "unavailable" };
      },
    );
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        void options
          .hostCredentialMint({
            hostId,
            reason: "missing",
          })
          .then(
            () => undefined,
            () => undefined,
          );
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).not.toEqual<HostCredentialProvisionOutcome>({
      kind: "unauthorized",
    });
    expectCleanTeardown(clearIntervalSpy);
  });

  // A sibling's sign-in saved after the failure was reported, before the probe settles on it: the probe settles on the sign-in now stored.
  it("does not report unauthorized when a sibling's sign-in is saved after the refusal of the one this lease held was reported", async () => {
    const SIBLING = "sibling-sign-in";
    const warned: string[] = [];
    // The failure is reported through the provisioning's own log line; from then on the store serves the sibling's sign-in.
    const logger: typeof noopLogger = {
      ...noopLogger,
      warn: (message, fields) => {
        warned.push(message);
        mocks.siblingSave.signIn = SIBLING;
        noopLogger.warn(message, fields);
      },
    };
    mocks.hostTokenTable = new Map();
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    // authn refuses the first mint, sent on A, and the refresh of A; the sibling's sign-in is good.
    const sentWith: string[] = [];
    mocks.hostTokenMintMock.mockImplementation(
      async (_authnBaseUrl: string, _hostId: string, signIn: string) => {
        sentWith.push(signIn);
        return sentWith.length === 1
          ? { kind: "sign-in-rejected" }
          : {
              kind: "ok",
              token: {
                token: "host-token-on-sibling",
                expiresAtMs: Date.now() + 3_600_000,
              },
            };
      },
    );
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        // The dial asks for its host-only token: the mint runs for the host the socket was selected for.
        capturedClientOptions().bearer("host-1");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn(), logger }),
    );

    expect(
      warned.filter(
        (message) =>
          message === "Host credential provisioning token mint refused",
      ),
    ).toHaveLength(1);
    expect(mocks.providedLease.current?.getBearerToken()).toBe(SIBLING);
    expect(sentWith).toEqual(["test-bearer-token", SIBLING]);
    expect(outcome).not.toEqual<HostCredentialProvisionOutcome>({
      kind: "unauthorized",
    });
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  // Evidence may wait; a verdict may not: a verdict the file's sign-in withdraws is no terminal effect.
  it("goes on to a new lap on the sibling's sign-in when it is saved before the gate's first adopting read of a refused mint woke the lap", async () => {
    const SIGN_IN_A = "test-bearer-token";
    const SIBLING = "sibling-sign-in";
    const sentWith: string[] = [];
    const readReached = createDeferred<void>();
    const readReleased = createDeferred<void>();
    // The refusal's report wakes the lap; the adopting read that follows it is held.
    const logger: typeof noopLogger = {
      ...noopLogger,
      warn: (message, fields) => {
        if (message === "Host credential provisioning token mint refused")
          mocks.adoptHold.current = {
            reached: () => readReached.resolve(undefined),
            release: readReleased.promise,
          };
        noopLogger.warn(message, fields);
      },
    };
    mocks.hostTokenTable = new Map();
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    // authn refuses the first mint, sent on A, and the refresh of A.
    mocks.hostTokenMintMock.mockImplementation(
      async (_authnBaseUrl: string, _hostId: string, signIn: string) => {
        sentWith.push(signIn);
        return sentWith.length === 1
          ? { kind: "sign-in-rejected" }
          : {
              kind: "ok",
              token: {
                token: "host-token-on-sibling",
                expiresAtMs: Date.now() + 3_600_000,
              },
            };
      },
    );
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.onSessionCreated = (_session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        // The dial asks for its host-only token: the mint runs for the host the socket was selected for.
        options.bearer("host-1");
        if (lapIndex === 1) return;
        void vi
          .waitFor(() => expect(sentWith).toHaveLength(2))
          .then(() => options.onHostCredentialState("host-1", "active"));
      }, 0);
    };

    const probe = provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn(), logger }),
    );
    const observed = probe.then(
      (outcome) => ({ status: "resolved" as const, outcome }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    await readReached.promise;
    // The sibling's save lands inside the held read: the file and the lease are on its sign-in.
    mocks.siblingSave.signIn = SIBLING;
    mocks.providedLease.current?.rotate(SIBLING);
    expect(mocks.providedLease.current?.getBearerToken()).toBe(SIBLING);
    readReleased.resolve(undefined);

    expect(await observed).toEqual({
      status: "resolved",
      outcome: { kind: "active", minted: false },
    });
    expect(sentWith).toEqual([SIGN_IN_A, SIBLING]);
    expect(mocks.subscribeMock).toHaveBeenCalledTimes(2);
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  // The guard for the case above: with no sibling's save, the refusal still stands and ends the probe at once.
  it("ends unauthorized at the wake, with no new lap, when the sign-in a refused mint woke the lap on is still the one stored", async () => {
    const SIGN_IN_A = "test-bearer-token";
    const sentWith: string[] = [];
    const deadlineMs = 5_000;
    mocks.hostTokenTable = new Map();
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.hostTokenMintMock.mockImplementation(
      async (_authnBaseUrl: string, _hostId: string, signIn: string) => {
        sentWith.push(signIn);
        return { kind: "sign-in-rejected" };
      },
    );
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        // The dial asks for its host-only token: the mint runs for the host the socket was selected for.
        capturedClientOptions().bearer("host-1");
      }, 0);
    };

    const startedAt = Date.now();
    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unauthorized",
    });
    expect(Date.now() - startedAt).toBeLessThan(deadlineMs);
    expect(sentWith).toEqual([SIGN_IN_A]);
    expect(mocks.subscribeMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  // A verdict may not wait: a refusal reported once the gate has judged is judged before the next lap.
  it("ends at once on a standing refusal reported after the gate answered a withdrawn one, without opening another lap", async () => {
    const SIGN_IN_A = "test-bearer-token";
    const SIBLING = "sibling-sign-in";
    const deadlineMs = 2_000;
    const sentWith: string[] = [];
    const readReached = createDeferred<void>();
    const readReleased = createDeferred<void>();
    const secondReported = createDeferred<void>();
    let reports = 0;
    // The first report wakes the lap and arms the held read; the second is the standing refusal.
    const logger: typeof noopLogger = {
      ...noopLogger,
      warn: (message, fields) => {
        if (message === "Host credential provisioning token mint refused") {
          reports += 1;
          if (reports === 1)
            mocks.adoptHold.current = {
              reached: () => readReached.resolve(undefined),
              release: readReleased.promise,
            };
          else secondReported.resolve(undefined);
        }
        noopLogger.warn(message, fields);
      },
    };
    mocks.hostTokenTable = new Map();
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    // The first mint, on A, is refused with its refresh; the next, on the sibling's sign-in, is a refusal that stands.
    mocks.hostTokenMintMock.mockImplementation(
      async (_authnBaseUrl: string, _hostId: string, signIn: string) => {
        sentWith.push(signIn);
        return sentWith.length === 1
          ? { kind: "sign-in-rejected" }
          : { kind: "not-a-member" };
      },
    );
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.onSessionCreated = (_session, lapIndex): void => {
      // Only the first lap's dial asks; a later lap has nothing to say.
      if (lapIndex !== 1) return;
      setTimeout(() => {
        // The dial asks for its host-only token: the mint runs for the host the socket was selected for.
        capturedClientOptions().bearer("host-1");
      }, 0);
    };
    // The gate has judged the first refusal withdrawn; before the loop gets that answer, a second mint is refused.
    mocks.gateJudged.after = async () => {
      capturedClientOptions().bearer("host-1");
      await secondReported.promise;
    };

    const startedAt = Date.now();
    const probe = provisionInstalledHostCredential(
      makeOptions({ deadlineMs, progress: vi.fn(), logger }),
    );
    await readReached.promise;
    // The sibling's save lands inside the gate's held read: the first gate answers null.
    mocks.siblingSave.signIn = SIBLING;
    mocks.providedLease.current?.rotate(SIBLING);
    expect(mocks.providedLease.current?.getBearerToken()).toBe(SIBLING);
    readReleased.resolve(undefined);

    const outcome = await probe;

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "not-a-member",
    });
    expect(mocks.subscribeMock).toHaveBeenCalledTimes(1);
    expect(Date.now() - startedAt).toBeLessThan(deadlineMs);
    expect(sentWith).toEqual([SIGN_IN_A, SIBLING]);
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  it("reports a refused mint when a fatal close follows it", async () => {
    const mint = createDeferred<{
      readonly kind: "not-a-member";
    }>();
    const recoverySettled = createDeferred<void>();
    const events: string[] = [];
    let orchestrationError: unknown = null;

    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.hostTokenMintMock.mockImplementationOnce(() => mint.promise);
    mocks.onSessionCreated = (session, lapIndex): void => {
      if (lapIndex !== 1) {
        return;
      }
      const auth = capturedClientOptions().auth;
      if (auth === null) {
        throw new Error("probe wired no reconnect revalidator");
      }
      setTimeout(() => {
        const recovery = auth.revalidateForReconnect();
        void recovery.then(
          () => {
            events.push("recovery-settled");
            recoverySettled.resolve(undefined);
          },
          (error: unknown) => {
            orchestrationError = error;
            recoverySettled.resolve(undefined);
          },
        );
        session.emitStatus(
          "closed",
          fatalReason(
            "host closed while the token mint was pending",
            "UNAUTHORIZED",
          ),
          null,
        );
        events.push("fatal-close");
        setTimeout(() => {
          events.push("mint-refused");
          mint.resolve({ kind: "not-a-member" });
        }, 20);
      }, 0);
    };

    const command = provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );
    const observedCommand = command.then(
      (outcome) => ({ status: "resolved" as const, outcome }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const settled = await observedCommand;
    if (mocks.hostTokenMintMock.mock.calls.length === 1) {
      await recoverySettled.promise;
    }

    expect(orchestrationError).toBeNull();
    expect(events.indexOf("fatal-close")).toBeLessThan(
      events.indexOf("mint-refused"),
    );
    expect(events).toContain("recovery-settled");
    expect(settled).toEqual({
      status: "resolved",
      outcome: { kind: "not-a-member" },
    });
    if (settled.status !== "resolved") {
      throw new Error("expected the probe to resolve");
    }
    expect(formatCredentialProvisionNote(settled.outcome)).toBe(
      "host authorization not confirmed - run `traycer host doctor` to see how to fix it",
    );
    expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1);
    expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
    expectCleanTeardown(clearIntervalSpy);
  }, 10_000);

  it("reports unsupported on a fatal close whose code is INCOMPATIBLE, before any state was observed", async () => {
    // This method failed the host's version-compatibility check on the
    // handshake itself (no state ever rode an ack), which is a capability gap
    // the self-heal covers - not an unreachable host and not the generic
    // "closed the stream" error the other fatal codes get.
    mocks.onSessionCreated = (session): void => {
      setTimeout(() => {
        session.emitStatus(
          "closed",
          fatalReason("simulated version mismatch", "INCOMPATIBLE"),
          null,
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unsupported",
    });
    expect(mocks.mintFlowMock).not.toHaveBeenCalled();
    expectCleanTeardown(clearIntervalSpy);
  });

  it.each(["wire refusal", "ack without state", "ack with state"] as const)(
    "names the host as the side to update on a released computer's %s",
    async (handshake) => {
      mocks.readHostPidMetadataMock.mockResolvedValue({
        ...localHostMetadata(),
        version: "1.5.4",
      });
      mocks.onSessionCreated = (session): void => {
        setTimeout(() => {
          const reason = fatalReason("Incompatible methods", "INCOMPATIBLE");
          if (reason.kind !== "fatalError") throw new Error("expected refusal");
          const options = capturedClientOptions();
          const host = processReleasedHosts.currentInstance("host-1");
          if (handshake === "wire refusal") {
            options.door.refused(reason.details, host);
          } else {
            options.door.admitted(host);
            if (handshake === "ack with state") {
              options.onHostCredentialState(host.hostId, "missing");
            }
          }
          session.emitStatus("closed", reason, null);
        }, 0);
      };

      const outcome = await provisionInstalledHostCredential(
        makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
      );

      expect(outcome).toEqual({ kind: "host-update-required" });
      expect(formatCredentialProvisionNote(outcome)).toBe(
        "the host is out of date - run 'traycer host update' to reinstall the latest host",
      );
    },
  );

  it("reports not-adopted on a fatal close after a mint was invoked", async () => {
    const hostId = "host-1";
    mocks.mintFlowMock.mockResolvedValueOnce(provisionedOutcome());
    mocks.onSessionCreated = (session, lapIndex): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        if (lapIndex === 1) {
          void options
            .hostCredentialMint({
              hostId,
              reason: "missing",
            })
            .then(
              () => undefined,
              () => undefined,
            );
          options.onHostCredentialState(hostId, "missing");
          return;
        }
        session.emitStatus(
          "closed",
          fatalReason(
            "simulated fatal close after a mint attempt",
            "UNAUTHORIZED",
          ),
          null,
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 5_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "not-adopted",
    });
    expect(mocks.mintFlowMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("resolves to an error outcome and keeps an unexpected diagnostic at debug level", async () => {
    const diagnostic =
      "unexpected-probe-marker path=/private/test/credentials body=distinctive";
    const warn = vi.fn();
    const debug = vi.fn();
    mocks.subscribeMock.mockImplementationOnce(() => {
      throw new Error(diagnostic);
    });

    const outcome = await provisionInstalledHostCredential(
      makeOptions({
        deadlineMs: 2_000,
        progress: vi.fn(),
        logger: { ...noopLogger, warn, debug },
      }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "error",
      message: diagnostic,
    });
    expect(warn).toHaveBeenCalledWith(
      "Host credential provisioning failed unexpectedly",
      { kind: "error" },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(diagnostic);
    expect(JSON.stringify(debug.mock.calls)).toContain(diagnostic);
    // The finally block runs on the error path too.
    expectCleanTeardown(clearIntervalSpy);
  });

  it("reports unauthorized when the host-token mint and its one sign-in refresh are refused", async () => {
    // Authn refuses the stored sign-in while minting this host's token. The
    // one refresh is refused too, so no later client can mint for the host.
    mocks.readHostPidMetadataMock.mockResolvedValue(localHostMetadata());
    mocks.hostTokenMintMock.mockResolvedValueOnce({ kind: "sign-in-rejected" });
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const recovery = capturedClientOptions().auth?.revalidateForReconnect();
        void recovery?.then(
          () => undefined,
          () => undefined,
        );
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 500, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unauthorized",
    });
    expect(mocks.hostTokenMintMock).toHaveBeenCalledTimes(1);
    expect(mocks.revalidateCurrentContextMock).toHaveBeenCalledTimes(1);
    expectCleanTeardown(clearIntervalSpy);
  });

  it("a mint that 401s, confirmed by a terminally rejected rotation, reports unauthorized", async () => {
    // `createCliHostCredentialMintFlow` fires `onUnauthorized` synchronously
    // before its own promise resolves (mirroring the real flow: the flag is
    // settled whenever the mint is), then still returns `{ kind:
    // "unavailable" }` - the stream contract has no richer kind. This probe
    // treats that specific failure as NOT client-local (the host accepted the
    // very same bearer to open this stream) and confirms via one rotation
    // before deciding: a terminal rejection means the sign-in is dead.
    const hostId = "host-1";
    mocks.revalidateCurrentContextMock.mockResolvedValue("rejected");
    mocks.mintFlowMock.mockImplementationOnce(
      async (): Promise<HostCredentialMintOutcome> => {
        const options = capturedMintFlowOptions();
        // The real flow reads the sign-in it sends before authn can answer 401.
        options.bearer();
        if (options.onUnauthorized !== null) {
          options.onUnauthorized();
        }
        return { kind: "unavailable" };
      },
    );
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        void options
          .hostCredentialMint({
            hostId,
            reason: "missing",
          })
          .then(
            () => undefined,
            () => undefined,
          );
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unauthorized",
    });
    expectCleanTeardown(clearIntervalSpy);
  });

  it("a mint that 401s, confirmed by a successful rotation, stays mint-unavailable - a later client can still mint", async () => {
    // The other half of the same confirmation: a successful rotation proves
    // the stored sign-in is alive, so the 401 was this run's own problem (an
    // expired access token this probe had not refreshed yet) rather than a
    // dead credential - the self-heal promise in `mint-unavailable` stays
    // true.
    const hostId = "host-1";
    mocks.revalidateCurrentContextMock.mockResolvedValue("rotated");
    mocks.mintFlowMock.mockImplementationOnce(
      async (): Promise<HostCredentialMintOutcome> => {
        const options = capturedMintFlowOptions();
        // The real flow reads the sign-in it sends before authn can answer 401.
        options.bearer();
        if (options.onUnauthorized !== null) {
          options.onUnauthorized();
        }
        return { kind: "unavailable" };
      },
    );
    mocks.onSessionCreated = (): void => {
      setTimeout(() => {
        const options = capturedClientOptions();
        void options
          .hostCredentialMint({
            hostId,
            reason: "missing",
          })
          .then(
            () => undefined,
            () => undefined,
          );
        options.onHostCredentialState(hostId, "missing");
      }, 0);
    };

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "mint-unavailable",
    });
    expectCleanTeardown(clearIntervalSpy);
  });

  it("does not START a revalidation once the deadline is spent", async () => {
    // The CLI sets `process.exitCode` instead of calling `process.exit`, so
    // the process waits for the event loop to drain: a rotation begun as the
    // budget ran out would hold `host install` open past its bound, and
    // disposing the store does not cancel one already in flight.
    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 0, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unreachable",
    });
    // Drive the hook DIRECTLY now the budget is spent, rather than scheduling
    // a timer: a timer late enough to be past the deadline is also late
    // enough to fire after the probe returned, which would assert nothing.
    const auth = capturedClientOptions().auth;
    if (auth === null) {
      throw new Error("expected the probe to wire a stream auth revalidator");
    }
    await expect(auth.revalidateForReconnect()).resolves.toBe("rejected");
    expect(mocks.hostTokenMintMock).not.toHaveBeenCalled();
    expect(mocks.revalidateCurrentContextMock).not.toHaveBeenCalled();
    expectCleanTeardown(clearIntervalSpy);
  });

  it("a throw during SETUP is mapped, not propagated, and releases what was already acquired", async () => {
    // The setup (endpoint poll, mint flow, credentials store, stream client)
    // used to run OUTSIDE this module's try. A throw there escaped the error
    // mapping entirely and surfaced out of `host install` - after the bytes
    // were swapped and the service started - turning a completed install into
    // a reported failure, and leaking the poll interval on the way out.
    mocks.createMintFlowMock.mockImplementationOnce(() => {
      throw new Error("simulated setup failure");
    });

    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 2_000, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "error",
      message: "simulated setup failure",
    });
    // The interval was armed before the throw, so it must be cleared; the
    // client never got constructed, so closing it must NOT be attempted.
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(mocks.clientCloseMock).not.toHaveBeenCalled();
    expect(mocks.subscribeMock).not.toHaveBeenCalled();
  });

  it("wires the SAME live AbortSignal into the revalidator and the mint flow, aborted once the probe settles", async () => {
    // The probe's own controller cancels its own remote work - the mint's
    // HTTP request and the locked credential rotation - on the way out, so an
    // abandoned one cannot keep a drain-to-exit CLI open past its deadline.
    // No `onSessionCreated` hook: nothing ever acks, so the lap's own bound
    // resolves the probe and every acquired resource is torn down in
    // `finally`, including this controller.
    const outcome = await provisionInstalledHostCredential(
      makeOptions({ deadlineMs: 300, progress: vi.fn() }),
    );

    expect(outcome).toEqual<HostCredentialProvisionOutcome>({
      kind: "unreachable",
    });
    expect(mocks.createStoreBackedRevalidatorMock).toHaveBeenCalledTimes(1);
    expect(mocks.createMintFlowMock).toHaveBeenCalledTimes(1);
    const revalidatorSignal =
      mocks.createStoreBackedRevalidatorMock.mock.calls[0][0].signal;
    const mintFlowSignal = mocks.createMintFlowMock.mock.calls[0][0].signal;
    if (revalidatorSignal === null) {
      throw new Error("expected the probe to wire a revalidator signal");
    }
    // Same controller backs both: they are cancelled together.
    expect(mintFlowSignal).toBe(revalidatorSignal);
    expect(revalidatorSignal.aborted).toBe(true);
  });
});
