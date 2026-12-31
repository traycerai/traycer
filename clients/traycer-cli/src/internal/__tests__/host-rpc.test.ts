import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDoorReason } from "@traycer/protocol/framework/door-reason";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  callHostRpc,
  callHostRpcAtEndpoint,
  callHostRpcAtResolvedEndpoint,
  callHostRpcWithDispatch,
  PLAIN_DISPATCH,
  toAgentCliError,
} from "../host-rpc";
import {
  canonicalResponseSchemaFor,
  parseCanonicalHostResponse,
} from "../canonical-host-response";
import { buildAgentSendCommand } from "../../commands/agent-send";
import { resolveHostAuth } from "../host-auth";
import { nextCasePerson, type CasePerson } from "./case-person-test-support";
import { hostTokenFailureCliError } from "../host-door-words";
import { readHostPidMetadata } from "../../host/pid-metadata";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "../../../../shared/host-transport/host-messenger";
import {
  createRetryingMessenger,
  RetryEpisodeOutcomeUnknownError,
} from "../../../../shared/host-transport/retrying-messenger";
import {
  markMayHaveReachedHost,
  markNeverSent,
  transportFailureBeforeSend,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { createCliCredentialsStore } from "../../store/credentials-store";
import type {
  CredentialsMutationStore,
  MutationResult,
} from "@traycer/protocol/config/credentials-mutation";
import {
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { CLI_ERROR_CODES, EXPECTED_CLI_ERROR_CODES } from "../../runner/errors";
import { config } from "../../config";
import {
  createHostTokenFilePersistence,
  hostTokensPath,
} from "@traycer-clients/shared/auth/host-token-file";
import { hostTokenSessionKey } from "@traycer-clients/shared/auth/host-token-store";
import type {
  HostRequestOptions,
  IHostMessenger,
} from "../../../../shared/host-transport/host-messenger";
import type { WsRpcClientOptions } from "../../../../shared/host-transport/ws-rpc-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { createOutput } from "../../runner/output";
import type { CommandContext } from "../../runner/runner";
import { resolveRuntimeContext } from "../../runner/runtime";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { getLatestContract } from "@traycer/protocol/framework/versioned-rpc";
import type {
  StreamMethodVersionRegistry,
  UncheckedStreamMethodVersionRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import type { ZodType } from "zod";
import {
  agentGetProviderProfileRateLimitsResponseSchema,
  agentGetProviderProfileRateLimitsResponseSchemaV7,
  agentGetProviderProfileRateLimitsResponseSchemaV8,
} from "@traycer/protocol/host/agent/profiles";
import { worktreeListAllForHostResponseSchemaV16 } from "@traycer/protocol/host";
import { browserScreencastServerFrameSchema } from "@traycer/protocol/host/browser/contracts";
import { listTerminalsResponseSchemaV23 } from "@traycer/protocol/host/terminal/unary-schemas";
import {
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV117,
  hostNotificationsSubscribeServerFrameSchemaV112,
} from "@traycer/protocol/host/notifications/host-notifications";
import {
  simulatorSessionsServerFrameSchemaV11,
  simulatorStreamServerFrameSchemaV10,
} from "@traycer/protocol/host/simulator/stream-contracts";
import { artifactSubscribeServerFrameSchemaV110 } from "@traycer/protocol/host/epic/artifact-subscribe";

/**
 * Mirrors `getLatestContract`'s traversal (highest major -> its
 * `latestMinor`) for a stream method registry - there is no shared helper
 * because `hostStreamRpcRegistry`'s validated shape carries no
 * `downgradePathsFromLatest`, so it fails `getLatestContract`'s
 * `MethodVersionRegistry` constraint outright.
 */
function latestStreamServerFrameSchema<
  Registry extends UncheckedStreamMethodVersionRegistry,
>(registry: StreamMethodVersionRegistry<Registry>): ZodType {
  const highestMajor = Math.max(
    ...Object.keys(registry)
      .map(Number)
      .filter((candidate) => Number.isInteger(candidate)),
  );
  const majorLine = registry[highestMajor];
  return majorLine.versions[majorLine.latestMinor].contract.serverFrameSchema;
}

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// Mock the WS transport + the credentials-store FACTORY; exercise the real
// store-backed revalidator + withCommitRetry + shared auth-aware wrapper so this
// verifies the CLI wiring (auth resolution, on-401 → locked `rotate` → lease
// rotate → retry) end-to-end without a socket. The rotate spend itself (the
// locked WAL commit) is covered in the protocol `credentials-mutation` tests.
//
// `requestMock` is declared via `vi.hoisted` so it exists when the hoisted
// `vi.mock` factory below captures it. `WsRpcClient` is mocked as a class so
// `new WsRpcClient(...)` is constructable; every instance shares `requestMock`.
const {
  requestMock,
  rpcClientConstructorMock,
  releaseIdleMock,
  testHome,
  fetchMock,
  requireCliHostSessionMock,
  agentEnvironment,
} = vi.hoisted(() => ({
  requestMock: vi.fn(),
  rpcClientConstructorMock: vi.fn(),
  releaseIdleMock: vi.fn(),
  testHome: { path: null as string | null },
  fetchMock: vi.fn(),
  requireCliHostSessionMock: vi.fn(),
  agentEnvironment: {
    capability: undefined as string | undefined,
    agentId: undefined as string | undefined,
    names: [] as string[],
  },
}));
const presentedHostTokens = vi.hoisted(() => [] as string[]);
/** The listener seam of each host session a call opened, so a case can see when a refusal ended the command. */
interface OpenedHostSession {
  readonly tokens: {
    readonly onRefusalEndingCommand: (listener: () => void) => () => void;
  };
}
const openedHostSessions = vi.hoisted(() => [] as OpenedHostSession[]);
/** Set once a call asks the gate for the judgement of a refusal that may end it. */
const gateEntry = vi.hoisted(() => ({ entered: false }));
/**
 * What a case does to the gate's two judgements: each runs `hold` first (when
 * set), then answers `answer` (when set) instead of reading the store, and
 * every ask is counted. `listeners` are the refusal listeners the call
 * attached, so a case can report evidence of a refusal.
 */
const gateHooks = vi.hoisted(() => ({
  refusalEnding: {
    calls: 0,
    hold: null as Promise<void> | null,
    answer: undefined as object | null | undefined,
    /** Runs as the answer is given. */
    afterAnswer: null as (() => void) | null,
  },
  signInRejection: {
    calls: 0,
    hold: null as Promise<void> | null,
    answer: undefined as object | null | undefined,
  },
  listeners: [] as ((evidence: never) => void)[],
}));

vi.mock("../agent-session-capability", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-capability")>();
  return {
    ...actual,
    PROCESS_AGENT_ENVIRONMENT: (name: string) => {
      agentEnvironment.names.push(name);
      if (name === "TRAYCER_AGENT_SESSION_CAPABILITY")
        return agentEnvironment.capability;
      return name === "TRAYCER_AGENT_ID" ? agentEnvironment.agentId : undefined;
    },
  };
});

vi.mock("../cli-host-tokens", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli-host-tokens")>();
  return {
    ...actual,
    requireCliHostSession: async (
      ...args: Parameters<typeof actual.requireCliHostSession>
    ) => {
      requireCliHostSessionMock(...args);
      const opened = await actual.requireCliHostSession(...args);
      const session = {
        ...opened,
        tokens: {
          ...opened.tokens,
          refusalEndingCommandNow: async (hostId: string) => {
            gateEntry.entered = true;
            const hooks = gateHooks.refusalEnding;
            hooks.calls += 1;
            if (hooks.hold !== null) await hooks.hold;
            if (hooks.answer !== undefined) {
              hooks.afterAnswer?.();
              return hooks.answer as never;
            }
            return opened.tokens.refusalEndingCommandNow(hostId);
          },
          signInRejectionNow: async (
            ...rejectionArgs: Parameters<
              typeof opened.tokens.signInRejectionNow
            >
          ) => {
            const hooks = gateHooks.signInRejection;
            hooks.calls += 1;
            if (hooks.hold !== null) await hooks.hold;
            if (hooks.answer !== undefined) return hooks.answer as never;
            return opened.tokens.signInRejectionNow(...rejectionArgs);
          },
          onRefusalEndingCommand: (
            listener: Parameters<
              typeof opened.tokens.onRefusalEndingCommand
            >[0],
          ) => {
            gateHooks.listeners.push(listener);
            return opened.tokens.onRefusalEndingCommand(listener);
          },
        },
      };
      openedHostSessions.push(session);
      return session;
    },
  };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => testHome.path ?? actual.homedir() }; // home-use homedir read fallback before the mock home is set
});

const loggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

// The transport tests assert errors directly. Persistent diagnostics are not
// part of their contract and must not touch the live CLI log.
vi.mock("../../logger", () => ({
  createCliLogger: () => loggerMock,
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
  noopLogger: loggerMock,
}));

type ClientOptions = WsRpcClientOptions<HostRpcRegistry>;

vi.mock(
  "../../../../shared/host-transport/ws-rpc-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-transport/ws-rpc-client")
      >();
    const { resolveStubbedCallBearer } = await import("./stub-rpc-bearer");
    return {
      // Only `WsRpcClient` is replaced; the real
      // `HOST_POST_OPEN_ATTESTATION_WINDOW_MS` stays, so the constructor
      // assertion below reads the value the CLI actually ships.
      ...actual,
      WsRpcClient: class {
        constructor(private readonly clientOptions: ClientOptions) {
          rpcClientConstructorMock(clientOptions);
        }

        request = async (
          method: string,
          params: unknown,
          options: HostRequestOptions,
        ) => {
          const sent = await resolveStubbedCallBearer(
            this.clientOptions,
            method,
            options,
          );
          presentedHostTokens.push(sent.authority.bearer.getBearerToken());
          return requestMock(method, params, sent);
        };
        requestWithResponseTimeout = async (
          method: string,
          params: unknown,
          _responseTimeoutMs: number,
          options: HostRequestOptions,
        ) => {
          const sent = await resolveStubbedCallBearer(
            this.clientOptions,
            method,
            options,
          );
          presentedHostTokens.push(sent.authority.bearer.getBearerToken());
          return requestMock(method, params, sent);
        };
        releaseIdleLocalSessions = releaseIdleMock;
      },
    };
  },
);

vi.mock("../host-auth", () => ({
  resolveHostAuth: vi.fn(),
}));

// Mock only the store FACTORY; the real store-backed revalidator + withCommitRetry
// run, so `rotate`'s outcome (driven per-test) flows through the actual on-401
// mapping and lease rotation.
vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return { ...actual, createCliCredentialsStore: vi.fn() };
});

vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: vi.fn(),
  };
});

const resolveAuthMock = vi.mocked(resolveHostAuth);
const pidMock = vi.mocked(readHostPidMetadata);
const createStoreMock = vi.mocked(createCliCredentialsStore);

// The on-401 revalidator drives `store.rotate`; the rest of the store surface is
// unused by host-rpc, so stub it and steer `rotate` per-test.
const rotateMock = vi.fn();
// The store's `read` serves what its `rotate` landed once it has answered, and
// before that the signed-in credentials the file's setup gives: the adopting
// read after a landed save installs them in the lease.
let landed: StoredCredentials | null = null;
// The person this case signs in as; a new one per case (see `nextCasePerson`).
function familyIdFor(userId: string): string {
  return `family-${userId}`;
}

function bearerForFamily(tag: string, familyId: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      familyId,
      iat: 1_800_000_000,
      exp: 1_900_000_000,
      jti: tag,
    }),
  ).toString("base64url");
  return `header.${payload}.signature`;
}

function personWithFamily(): CasePerson {
  const person = nextCasePerson();
  return {
    ...person,
    signIn: bearerForFamily(
      `sign-in-${person.userId}`,
      familyIdFor(person.userId),
    ),
  };
}

let person: CasePerson = personWithFamily();
function personFamilyId(): string {
  return familyIdFor(person.userId);
}

function credentialsFor(token: string): StoredCredentials {
  return {
    token,
    refreshToken: `${person.userId}-refresh`,
    savedAt: "2026-01-01T00:00:00.000Z",
    user: { id: person.userId, email: "a@b.c", name: "A" },
  };
}

function signedIn(): StoredCredentials {
  return credentialsFor(person.signIn);
}
// When set, the first store read after the call asked the gate is held until `release` settles.
const readHold: {
  current: {
    readonly reached: () => void;
    readonly release: Promise<void>;
  } | null;
} = { current: null };
const fakeStore: CredentialsMutationStore = {
  read: vi.fn(async () => {
    const hold = readHold.current;
    if (hold !== null && gateEntry.entered) {
      readHold.current = null;
      hold.reached();
      await hold.release;
    }
    return landed ?? signedIn();
  }),
  rotate: vi.fn(async (...args: unknown[]): Promise<MutationResult> => {
    const result: MutationResult = await rotateMock(...args);
    landed = result.credentials;
    if (landed !== null)
      await writeCredentialsFile(
        cliCredentialsPath(config.environment),
        landed,
        0,
      );
    return result;
  }),
  signIn: vi.fn(),
  signOut: vi.fn(),
  signOutIfToken: vi.fn(),
  signOutIfAccount: vi.fn(),
  drainQuarantine: vi.fn(),
  updateProfile: vi.fn(),
  guardedSignIn: vi.fn(),
  migrateFirstWrite: vi.fn(),
  hasPendingContinuation: vi.fn(() => false),
  dispose: vi.fn(),
};

const METHOD = "agent.list";

/**
 * A host token already run out is held: a call is sent with it at once while
 * the mint for a new one runs beside it.
 */
async function holdHostToken(
  hostId: string,
  token: string,
  expiresAtMs: number,
): Promise<void> {
  await createHostTokenFilePersistence({
    environment: config.environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 10,
  }).update((table) => {
    const sessions = new Map(table);
    const partition = hostTokenSessionKey(person.userId, personFamilyId());
    const hosts = new Map(sessions.get(partition) ?? []);
    hosts.set(hostId, { token, expiresAtMs });
    sessions.set(partition, hosts);
    return sessions;
  });
}

async function holdRanOutHostToken(): Promise<void> {
  await holdHostToken("d1", "ran-out", Date.now() - 1_000);
}

function agentSendCommand(): Promise<unknown> {
  const runtime = resolveRuntimeContext(
    { json: false, quiet: false, noProgress: false, noBootstrap: false },
    {},
  );
  const output = createOutput(runtime);
  const context: CommandContext = {
    runtime,
    output,
    progress: (info) => output.progress(info),
  };
  return buildAgentSendCommand({
    epicId: "epic-1",
    senderAgentId: "agent-1",
    to: "agent-2",
    message: "capability probe",
    expectReply: false,
    responseId: null,
    workspace: null,
  })(context);
}

function fatalDoorError(args: {
  readonly code: "UNAUTHORIZED" | "FORBIDDEN";
  readonly doorReason: HostDoorReason;
  readonly message: string;
  readonly method: string;
}): HostRpcError {
  return new HostRpcError({
    code: args.code,
    message: args.message,
    requestId: "door-refusal",
    method: args.method,
    fatalDetails: {
      code: args.code,
      reason: args.message,
      incompatibleMethods: null,
      upgradeGuidance: null,
      doorReason: args.doorReason,
    },
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  requestMock.mockReset();
  fetchMock.mockReset();
  rotateMock.mockReset();
  landed = null;
  readHold.current = null;
  gateEntry.entered = false;
  for (const hooks of [gateHooks.refusalEnding, gateHooks.signInRejection]) {
    hooks.calls = 0;
    hooks.hold = null;
    hooks.answer = undefined;
  }
  gateHooks.refusalEnding.afterAnswer = null;
  gateHooks.listeners.length = 0;
  person = personWithFamily();
  presentedHostTokens.length = 0;
  openedHostSessions.length = 0;
  agentEnvironment.capability = undefined;
  agentEnvironment.agentId = undefined;
  agentEnvironment.names.length = 0;
  requireCliHostSessionMock.mockReset();
  testHome.path = await mkdtemp(join(tmpdir(), "traycer-cli-host-rpc-"));
  // The CLI stores a host-only token only for the person this file holds.
  await writeCredentialsFile(
    cliCredentialsPath(config.environment),
    signedIn(),
    0,
  );
  fetchMock.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          session_grant: `host-token-${fetchMock.mock.calls.length}`,
          session_grant_expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);
  resolveAuthMock.mockResolvedValue({
    token: person.signIn,
    authnBaseUrl: "https://authn.test",
    userId: person.userId,
  });
  pidMock.mockResolvedValue({
    pid: 1,
    hostId: "d1",
    version: "2.0.0",
    websocketUrl: "ws://127.0.0.1:9/rpc",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: null,
    processStartIdentityRead: "absent",
    // Mirrors the real reader, which now always reports the host's Layer 0
    // verdict. `null` = this fixture's host recorded no attempt.
    layer0: null,
    layer0Slot: null,
  });
  createStoreMock.mockReturnValue(fakeStore);
});

afterEach(async () => {
  // A case that times out under fake timers never reaches its own restore.
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  const home = testHome.path;
  testHome.path = null;
  if (home !== null) await rm(home, { recursive: true, force: true });
});

describe("agent command capability", () => {
  it("sends the supplied capability through a unary command without normal auth", async () => {
    const capability = "00000000-0000-4000-8000-000000000011";
    agentEnvironment.capability = capability;
    requestMock.mockResolvedValue({ responseId: null, screening: null });

    const result = await agentSendCommand();

    expect(result).toMatchObject({ exitCode: 0 });
    expect(presentedHostTokens).toEqual([capability]);
    expect(agentEnvironment.names).toEqual([
      "TRAYCER_AGENT_SESSION_CAPABILITY",
    ]);
    expect(resolveAuthMock).not.toHaveBeenCalled();
    expect(requireCliHostSessionMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    const loggerCalls = [
      ...loggerMock.debug.mock.calls,
      ...loggerMock.info.mock.calls,
      ...loggerMock.warn.mock.calls,
      ...loggerMock.error.mock.calls,
    ];
    expect(JSON.stringify(loggerCalls)).not.toContain(capability);
  });

  it("refuses a capabilityless agent with no known old host before dialing or minting credentials", async () => {
    agentEnvironment.agentId = "agent-from-fake-environment";

    const error = await agentSendCommand().catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
      message:
        "traycer: this shell is missing the agent session credential.\nRun it from the agent's Traycer chat. Task and agent IDs alone don’t grant access.",
    });
    expect(agentEnvironment.names).toEqual([
      "TRAYCER_AGENT_SESSION_CAPABILITY",
      "TRAYCER_AGENT_ID",
    ]);
    expect(resolveAuthMock).not.toHaveBeenCalled();
    expect(pidMock).toHaveBeenCalledOnce();
    expect(rpcClientConstructorMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
    expect(requireCliHostSessionMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a capability refusal terminal without reading a replacement credential", async () => {
    const capability = "00000000-0000-4000-8000-000000000012";
    agentEnvironment.capability = capability;
    requestMock.mockRejectedValue(
      fatalDoorError({
        code: "UNAUTHORIZED",
        doorReason: "not_admitted",
        message: "The agent session is not admitted.",
        method: "agent.sendMessage",
      }),
    );

    const error = await agentSendCommand().catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message: "The agent session is not admitted.",
    });
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(presentedHostTokens).toEqual([capability]);
    expect(agentEnvironment.names).toEqual([
      "TRAYCER_AGENT_SESSION_CAPABILITY",
    ]);
    expect(resolveAuthMock).not.toHaveBeenCalled();
    expect(requireCliHostSessionMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rotateMock).not.toHaveBeenCalled();
  });

  it("uses ordinary sign-in auth for the same command outside an agent session", async () => {
    requestMock.mockResolvedValue({ responseId: null, screening: null });

    const result = await agentSendCommand();

    expect(result).toMatchObject({ exitCode: 0 });
    expect(agentEnvironment.names).toEqual([
      "TRAYCER_AGENT_SESSION_CAPABILITY",
      "TRAYCER_AGENT_ID",
    ]);
    expect(resolveAuthMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requireCliHostSessionMock).toHaveBeenCalledTimes(1);
    expect(presentedHostTokens).toEqual(["host-token-1"]);
  });
});

describe("callHostRpc", () => {
  it("throws a friendly error when not signed in", async () => {
    resolveAuthMock.mockResolvedValue(null);
    await expect(
      callHostRpc(METHOD, {
        epicId: "e",
        senderAgentId: "agent-1",
        scope: "user",
      }),
    ).rejects.toThrow(/traycer login/);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("delegates to the shared client and returns the result", async () => {
    requestMock.mockResolvedValue({ agents: [] });
    const params = {
      epicId: "e",
      senderAgentId: "agent-1",
      scope: "user" as const,
    };
    const result = await callHostRpc(METHOD, params);
    expect(result).toEqual({ agents: [] });
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith(
      METHOD,
      params,
      expect.objectContaining({
        // `host.status`-style CLI unary calls are reads: a `null` key asserts
        // no deduplication property, matching the production call site.
        idempotencyKey: null,
        authority: expect.objectContaining({
          endpoint: {
            hostId: "d1",
            websocketUrl: "ws://127.0.0.1:9/rpc",
            hostVersion: "2.0.0",
          },
          bearer: expect.objectContaining({
            identity: { userId: person.userId },
          }),
          abortSignal: expect.any(AbortSignal),
        }),
      }),
    );
    expect(rotateMock).not.toHaveBeenCalled();
    // The per-run store is always disposed on the success path (finally), so a
    // `commit-failed` continuation timer can't outlive the command.
    expect(fakeStore.dispose).toHaveBeenCalledTimes(1);
    expect(releaseIdleMock).toHaveBeenCalledTimes(1);
  });

  it("opens with the stored host-only token without asking authn", async () => {
    await holdHostToken("d1", "held-host-token", Date.now() + 10 * 60_000);
    requestMock.mockResolvedValue({ agents: [] });

    await callHostRpcAtEndpoint(
      METHOD,
      { epicId: "e", senderAgentId: "agent-1", scope: "user" },
      { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
    );

    expect(presentedHostTokens).toEqual(["held-host-token"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("mints once and saves a private host-only token when none is held", async () => {
    requestMock.mockResolvedValue({ agents: [] });

    await callHostRpcAtEndpoint(
      METHOD,
      { epicId: "e", senderAgentId: "agent-1", scope: "user" },
      { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(presentedHostTokens).toEqual(["host-token-1"]);
    const path = hostTokensPath(config.environment);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const saved = await readFile(path, "utf8");
    expect(JSON.parse(saved)).toMatchObject({
      version: 2,
      sessions: {
        [hostTokenSessionKey(person.userId, personFamilyId())]: {
          d1: { token: "host-token-1" },
        },
      },
    });
    expect(saved).not.toContain(person.signIn);
  });

  it("dials with an attestation window that outlasts the host's post-openAck deadline", async () => {
    requestMock.mockResolvedValue({ agents: [] });

    await callHostRpc(METHOD, {
      epicId: "e",
      senderAgentId: "agent-1",
      scope: "user",
    });

    // The CLI gives up on a response after 15s, but a stalled host only attests
    // that it never dispatched the request once its own 30s post-`openAck`
    // timer finally runs - measured at 35.7-40.8s in issue #726, and up to
    // ~45s for the profiled stall class. Without a window that outlasts that,
    // the CLI closes the socket early and the recoverable stall surfaces as an
    // ambiguous, non-retryable failure.
    expect(rpcClientConstructorMock).toHaveBeenCalledTimes(1);
    const options: unknown = rpcClientConstructorMock.mock.calls[0]?.[0];
    expect(options).toMatchObject({
      frameTimeoutMs: 15_000,
      hostAttestationWindowMs: 50_000,
    });
  });

  it("a fail-fast dispatch dials with a zero attestation window so a miss fails at the 15s response deadline", async () => {
    requestMock.mockResolvedValue({ agents: [] });

    await callHostRpcWithDispatch(
      METHOD,
      { epicId: "e", senderAgentId: "agent-1", scope: "user" },
      { ...PLAIN_DISPATCH, failFast: true },
    );

    // A fail-fast call never redials, so waiting for an attestation it cannot
    // act on would only inflate time-to-failure. The policy therefore opts out
    // of the window entirely while keeping the same 15s frame budget.
    expect(rpcClientConstructorMock).toHaveBeenCalledTimes(1);
    const options: unknown = rpcClientConstructorMock.mock.calls[0]?.[0];
    expect(options).toMatchObject({
      frameTimeoutMs: 15_000,
      hostAttestationWindowMs: 0,
    });
  });

  it("rejects invalid host metadata endpoints before constructing the WS client", async () => {
    pidMock.mockResolvedValue({
      pid: process.pid,
      hostId: "d1",
      version: "1.0.0",
      websocketUrl: "ws://attacker.example:9/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: null,
      processStartIdentityRead: "absent",
      layer0: null,
      layer0Slot: null,
    });

    await expect(
      callHostRpc(METHOD, {
        epicId: "e",
        senderAgentId: "agent-1",
        scope: "user",
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
    });
    expect(rpcClientConstructorMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it.each(["token_expired", "not_admitted"] as const)(
    "mints one replacement after a %s door refusal",
    async (doorReason) => {
      requestMock
        .mockRejectedValueOnce(
          new HostRpcError({
            code: "UNAUTHORIZED",
            message: "expired",
            requestId: "r1",
            method: METHOD,
            fatalDetails: {
              code: "UNAUTHORIZED",
              reason: "expired",
              incompatibleMethods: null,
              upgradeGuidance: null,
              doorReason,
            },
          }),
        )
        .mockResolvedValueOnce({ agents: [] });

      const result = await callHostRpc(METHOD, {
        epicId: "e",
        senderAgentId: "agent-1",
        scope: "user",
      });

      expect(result).toEqual({ agents: [] });
      expect(rotateMock).not.toHaveBeenCalled();
      expect(requestMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(presentedHostTokens).toEqual(["host-token-1", "host-token-2"]);
    },
  );

  it.each(["UNAUTHORIZED", "TEAM_MEMBERSHIP_REQUIRED"] as const)(
    "maps a reasonless non-retryable %s refusal to the older-host line",
    async (code) => {
      requestMock.mockRejectedValue(
        new HostRpcError({
          code: code === "TEAM_MEMBERSHIP_REQUIRED" ? "FORBIDDEN" : code,
          message: "legacy host refusal",
          requestId: "r1",
          method: METHOD,
          fatalDetails: {
            code,
            reason: "legacy host refusal",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
        }),
      );

      await expect(
        toAgentCliError(
          callHostRpcAtEndpoint(
            METHOD,
            { epicId: "e", senderAgentId: "agent-1", scope: "user" },
            { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
          ),
        ),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_INCOMPATIBLE,
        message:
          "The host is out of date. Reinstall the latest host with 'traycer host update'.",
      });
      expect(requestMock).toHaveBeenCalledTimes(1);
    },
  );

  it("refreshes the sign-in once when authn rejects a mint, then mints again", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_grant: "host-token-after-refresh",
            session_grant_expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    rotateMock.mockResolvedValue({
      outcome: "applied",
      credentials: {
        ...credentialsFor(
          bearerForFamily("refreshed-sign-in", personFamilyId()),
        ),
        refreshToken: "tok-2-refresh",
      },
      rejection: null,
      diskPressure: "clear",
    });
    requestMock.mockResolvedValue({ agents: [] });

    const result = await callHostRpcAtEndpoint(
      METHOD,
      { epicId: "e", senderAgentId: "agent-1", scope: "user" },
      { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
    );

    expect(result).toEqual({ agents: [] });
    expect(rotateMock).toHaveBeenCalledTimes(1);
    expect(rotateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedUserId: person.userId,
        expectedToken: person.signIn,
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(presentedHostTokens).toEqual(["host-token-after-refresh"]);
  });

  it("reports a refused sign-in refresh as a rejected stored credential", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    rotateMock.mockResolvedValue({
      outcome: "refresh-rejected-credential",
      credentials: null,
      rejection: null,
      diskPressure: null,
    });

    await expect(
      toAgentCliError(
        callHostRpcAtEndpoint(
          METHOD,
          { epicId: "e", senderAgentId: "agent-1", scope: "user" },
          { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "The stored credential was rejected. Run `traycer login` to re-authenticate.",
    });
    expect(rotateMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("fails with the call's own wire error, not a rejected credential, when a sibling saves a sign-in during the pre-work gate's read", async () => {
    await holdRanOutHostToken();
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    rotateMock.mockResolvedValue({
      outcome: "refresh-rejected-credential",
      credentials: null,
      rejection: null,
      diskPressure: null,
    });
    // The mint is refused and so is its refresh, and the call asks the gate
    // before any request is written. A sibling saves its own sign-in in the
    // gate's adopting read, the first store read it makes: the gate adopts
    // that sign-in and ends nothing, so the call is written, and then fails
    // with an error unrelated to any credential.
    let readReached = (): void => undefined;
    const gateRead = new Promise<void>((resolve) => {
      readReached = resolve;
    });
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    readHold.current = { reached: readReached, release: released };
    requestMock.mockRejectedValue(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "WebSocket frame timed out after 15000ms",
        requestId: "r1",
        method: METHOD,
        fatalDetails: null,
      }),
    );
    const settled = toAgentCliError(
      callHostRpcAtEndpoint(
        METHOD,
        { epicId: "e", senderAgentId: "agent-1", scope: "user" },
        { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
      ),
    ).then(
      () => {
        throw new Error("the call was expected to fail");
      },
      (error: unknown) => error,
    );
    try {
      await gateRead;
      landed = {
        ...credentialsFor(bearerForFamily("sibling-sign-in", personFamilyId())),
        refreshToken: "sibling-sign-in-refresh",
      };
      await writeCredentialsFile(
        cliCredentialsPath(config.environment),
        landed,
        0,
      );
      release();

      expect(await settled).toMatchObject({
        code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      });
      expect(requestMock).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await settled.catch(() => undefined);
    }
  });

  describe("a door refusal after a refused mint and a refused sign-in refresh", () => {
    /**
     * The call is on the wire on a host token that has run out; the mint
     * beside it is refused on the stored sign-in A and so is its refresh, and
     * that is reported to the call. Without a sibling's save the pre-work
     * gate ends the call before any request is written. With `duringGateRead`,
     * a sibling's sign-in B is saved while the gate's adopting read, the first
     * store read once the call asks the gate, is held: the gate adopts B,
     * ends nothing, and the request, written, fails with the door's refusal.
     */
    async function failedByDoorRefusal(duringGateRead: boolean): Promise<{
      readonly error: unknown;
      readonly storedWhenReleased: string | undefined;
    }> {
      await holdRanOutHostToken();
      // authn refuses every mint on A: the messenger's retry of the door
      // refusal mints again, on the sibling's B when it saved one, which
      // authn takes.
      fetchMock.mockImplementation(async () =>
        landed === null
          ? new Response("", { status: 401 })
          : new Response(
              JSON.stringify({
                session_grant: "sibling-host-token",
                session_grant_expires_in: 3600,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
      );
      rotateMock.mockResolvedValue({
        outcome: "refresh-rejected-credential",
        credentials: null,
        rejection: null,
        diskPressure: null,
      });
      let readReached = (): void => undefined;
      const gateRead = new Promise<void>((resolve) => {
        readReached = resolve;
      });
      let release = (): void => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The pre-work gate's adopting read is the first store read once the
      // call asks the gate; a sibling's save lands in it.
      if (duringGateRead)
        readHold.current = { reached: readReached, release: released };
      requestMock.mockImplementation(async () => {
        throw fatalDoorError({
          code: "UNAUTHORIZED",
          doorReason: "token_expired",
          message: "host refused the token",
          method: METHOD,
        });
      });
      const settled = toAgentCliError(
        callHostRpcAtEndpoint(
          METHOD,
          { epicId: "e", senderAgentId: "agent-1", scope: "user" },
          { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
        ),
      ).then(
        () => {
          throw new Error("the call was expected to fail");
        },
        (error: unknown) => error,
      );
      try {
        let storedWhenReleased: string | undefined;
        if (duringGateRead) {
          await gateRead;
          // The sibling's save lands in the held read.
          landed = {
            ...credentialsFor(
              bearerForFamily("sibling-sign-in", personFamilyId()),
            ),
            refreshToken: "sibling-sign-in-refresh",
          };
          await writeCredentialsFile(
            cliCredentialsPath(config.environment),
            landed,
            0,
          );
          storedWhenReleased = (await fakeStore.read())?.token;
          release();
        }
        return { error: await settled, storedWhenReleased };
      } finally {
        release();
        await settled.catch(() => undefined);
      }
    }

    it("maps the refusal the call failed with, not a rejected sign-in, when a sibling saves a sign-in during the gate's read", async () => {
      const { error, storedWhenReleased } = await failedByDoorRefusal(true);

      expect(storedWhenReleased).toBe(
        bearerForFamily("sibling-sign-in", personFamilyId()),
      );
      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "host refused the token",
      });
      // The gate adopted the sibling's sign-in and ended nothing: the call was written.
      expect(requestMock).toHaveBeenCalled();
    });

    it("ends with the stored-credential line when no sibling saved a sign-in and the one stored is still refused", async () => {
      const { error } = await failedByDoorRefusal(false);

      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message:
          "The stored credential was rejected. Run `traycer login` to re-authenticate.",
      });
      // Ended by the gate before any request was written.
      expect(requestMock).not.toHaveBeenCalled();
    });
  });

  it("reports a rejected stored credential when an expired host token's mint and sign-in refresh are refused", async () => {
    await holdHostToken("d1", "held-host-token", Date.now() + 10 * 60_000);
    requestMock.mockRejectedValue(
      new HostRpcError({
        code: "UNAUTHORIZED",
        message: "expired",
        requestId: "r1",
        method: METHOD,
        fatalDetails: {
          code: "UNAUTHORIZED",
          reason: "expired",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: "token_expired",
        },
      }),
    );
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    rotateMock.mockResolvedValue({
      outcome: "refresh-rejected-credential",
      credentials: null,
      rejection: null,
      diskPressure: null,
    });

    await expect(
      toAgentCliError(
        callHostRpcAtEndpoint(
          METHOD,
          { epicId: "e", senderAgentId: "agent-1", scope: "user" },
          { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "The stored credential was rejected. Run `traycer login` to re-authenticate.",
    });
    expect(rotateMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a rejected stored credential when a not_admitted refusal's fresh mint and sign-in refresh are refused", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_grant: "initial-host-token",
            session_grant_expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(new Response("", { status: 401 }));
    requestMock.mockRejectedValue(
      fatalDoorError({
        code: "UNAUTHORIZED",
        doorReason: "not_admitted",
        message: "The account is not admitted to this computer.",
        method: METHOD,
      }),
    );
    rotateMock.mockResolvedValue({
      outcome: "refresh-rejected-credential",
      credentials: null,
      rejection: null,
      diskPressure: null,
    });

    await expect(
      toAgentCliError(
        callHostRpcAtEndpoint(
          METHOD,
          { epicId: "e", senderAgentId: "agent-1", scope: "user" },
          { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "The stored credential was rejected. Run `traycer login` to re-authenticate.",
    });
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(rotateMock).toHaveBeenCalledTimes(1);
  });

  it("reports a rejected stored credential when a session_revoked refusal's sign-in refresh is refused", async () => {
    requestMock.mockRejectedValue(
      new HostRpcError({
        code: "UNAUTHORIZED",
        message: "The session was revoked.",
        requestId: "session-revoked",
        method: METHOD,
        fatalDetails: {
          code: "UNAUTHORIZED",
          reason: "The session was revoked.",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: "session_revoked",
        },
      }),
    );
    rotateMock.mockResolvedValue({
      outcome: "refresh-rejected-credential",
      credentials: null,
      rejection: null,
      diskPressure: null,
    });

    await expect(
      toAgentCliError(
        callHostRpcAtEndpoint(
          METHOD,
          { epicId: "e", senderAgentId: "agent-1", scope: "user" },
          { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "The stored credential was rejected. Run `traycer login` to re-authenticate.",
    });
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rotateMock).toHaveBeenCalledTimes(1);
  });

  it("does not rotate on a non-UNAUTHORIZED error", async () => {
    requestMock.mockRejectedValue(
      new HostRpcError({
        code: "FORBIDDEN",
        message: "nope",
        requestId: "r1",
        method: METHOD,
        fatalDetails: null,
      }),
    );
    await expect(
      callHostRpc(METHOD, {
        epicId: "e",
        senderAgentId: "agent-1",
        scope: "user",
      }),
    ).rejects.toBeInstanceOf(HostRpcError);
    expect(rotateMock).not.toHaveBeenCalled();
    expect(requestMock).toHaveBeenCalledTimes(1);
    // The store is disposed on the throw path too (finally), not just success.
    expect(fakeStore.dispose).toHaveBeenCalledTimes(1);
  });

  it("maps per-feature host unsupported errors distinctly from incompatibility", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: "E_HOST_UNSUPPORTED",
            message:
              "This host does not support 'agent.future'. Upgrade the host to use this feature.",
            requestId: "r1",
            method: "agent.future",
            fatalDetails: null,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNSUPPORTED,
      message:
        "traycer: This host does not support 'agent.future'. Upgrade the host to use this feature.",
      details: {
        hostShouldUpgrade: true,
        method: "agent.future",
      },
    });
  });

  it.each([
    ["E_FACTORY_METRIC_NOT_FOUND", CLI_ERROR_CODES.FACTORY_METRIC_NOT_FOUND],
    ["E_FACTORY_METRIC_CONFLICT", CLI_ERROR_CODES.FACTORY_METRIC_CONFLICT],
    [
      "E_FACTORY_METRICS_NOT_OFFERED",
      CLI_ERROR_CODES.FACTORY_METRICS_NOT_OFFERED,
    ],
  ] as const)(
    "maps the host's %s refusal of a metrics publish to the same-named CLI code",
    async (hostCode, cliCode) => {
      expect(cliCode).toBe(hostCode);
      expect(EXPECTED_CLI_ERROR_CODES.has(cliCode)).toBe(true);
      await expect(
        toAgentCliError(
          Promise.reject(
            new HostRpcError({
              code: hostCode,
              message: "The metric is not defined for this task.",
              requestId: "r1",
              method: "host.factory.metrics.publish",
              fatalDetails: null,
            }),
          ),
        ),
      ).rejects.toMatchObject({
        code: cliCode,
        message: "traycer: The metric is not defined for this task.",
        details: null,
      });
    },
  );

  it("maps oversized agent messages to invalid argument", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: "MESSAGE_TOO_LARGE",
            message: "Message exceeds the maximum size.",
            requestId: "r1",
            method: "agent.sendMessage",
            fatalDetails: null,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "traycer: Message exceeds the maximum size.",
      details: null,
    });
  });

  // The host answers these with a typed wire code for a state of the person's
  // own machine or workspace, and its message names the remedy. Each used to
  // fall through to UNEXPECTED, which the runner captures as a CLI defect
  // (TRAYCER-CLI-7). The mapped code must also be one the runner leaves
  // uncaptured, so each case checks both.
  it.each([
    {
      wire: "WORKTREE_MISSING" as const,
      cli: CLI_ERROR_CODES.WORKTREE_MISSING,
      message:
        "A bound folder is missing on disk: /gone. Restore it, re-bind to another folder, or remove it to continue.",
    },
    {
      wire: "WORKSPACE_BINDING_REQUIRED" as const,
      cli: CLI_ERROR_CODES.WORKSPACE_BINDING_REQUIRED,
      message:
        "Unable to resolve this agent's workspace selection. Choose a workspace before sending a message.",
    },
    {
      wire: "E_HOST_STORAGE_FULL" as const,
      cli: CLI_ERROR_CODES.HOST_STORAGE_FULL,
      message:
        "The host machine is out of disk space. Free some space on it, then try again.",
    },
    {
      // A transcript read whose only copy is behind a cloud that gave no
      // verdict: not a not-found, and not a CLI defect.
      wire: "E_CLOUD_UNREACHABLE" as const,
      cli: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message:
        "agent.getTranscript: cannot read agent 'a1' because the cloud could not be reached, so its published copy could not be read. Check this machine's network and try again.",
    },
    {
      // The host's own egress budget refused the call: retryable, like a
      // cloud that gave no verdict.
      wire: "E_CLOUD_REQUEST_REFUSED" as const,
      cli: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message:
        "cloud request refused by the host egress budget (breaker-open, family=bots)",
    },
    {
      // Sent for a reply on a thread that belongs to another pair
      // (RESPONSE_ID_MISMATCH): the caller's own input.
      wire: "E_INVALID_ARGUMENT" as const,
      cli: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "agent.sendMessage: RESPONSE_ID_MISMATCH - 'r1' belongs to a different (sender, receiver) pair.",
    },
  ])(
    "maps the host's $wire refusal to an expected CLI code and keeps its message",
    async ({ wire, cli, message }) => {
      const mapped = await toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: wire,
            message,
            requestId: "r1",
            method: "agent.sendMessage",
            fatalDetails: null,
          }),
        ),
      ).catch((error: unknown) => error);
      expect(mapped).toMatchObject({
        code: cli,
        message: `traycer: ${message}`,
        details: null,
        exitCode: 1,
      });
      expect(EXPECTED_CLI_ERROR_CODES.has(cli)).toBe(true);
    },
  );

  // The host sends a request that names a managed profile it cannot use as a
  // 400 `RPC_ERROR` with one of four fixed messages (the person's own
  // selection, TRAYCER-CLI-4W). They end as the expected INVALID_ARGUMENT, with
  // the same output the host's `E_INVALID_ARGUMENT` gets.
  it.each([
    'No profile "p-1" is registered for provider "claude-code".',
    'Profile "p-1" for provider "claude-code" was removed and can no longer be used.',
    'Profile "p-1" for provider "claude-code" is still completing setup and cannot be used yet.',
    'Provider "cursor" does not support managed profiles.',
  ])(
    "maps an RPC_ERROR carrying the profile-selection refusal %s to an expected INVALID_ARGUMENT",
    async (message) => {
      const mapped = await toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: "RPC_ERROR",
            message,
            requestId: "r1",
            method: "agent.sendMessage",
            fatalDetails: null,
          }),
        ),
      ).catch((error: unknown) => error);
      expect(mapped).toMatchObject({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: `traycer: ${message}`,
        details: null,
        exitCode: 1,
      });
    },
  );

  it("maps an older host's unknown-profile refusal under RPC_ERROR to INVALID_ARGUMENT", async () => {
    const message =
      'No profile "work" is registered for provider "claude-code".';
    const mapped = await toAgentCliError(
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message,
          requestId: "r1",
          method: "agent.sendMessage",
          fatalDetails: null,
        }),
      ),
    ).catch((error: unknown) => error);

    expect(mapped).toMatchObject({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `traycer: ${message}`,
      details: null,
      exitCode: 1,
    });
  });

  // The host names the removed account's id in its sentence; the CLI prints
  // the missing-profile sentence instead, whatever the host said.
  it.each([
    'No profile "work" is registered for provider "claude-code".',
    "The provider request was refused for another reason.",
  ])(
    "maps removed-by-person to the missing-profile sentence (%s)",
    async (message) => {
      const mapped = await toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: "removed-by-person",
            message,
            requestId: "r1",
            method: "agent.sendMessage",
            fatalDetails: null,
          }),
        ),
      ).catch((error: unknown) => error);

      expect(mapped).toMatchObject({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: "traycer: That profile no longer exists. Choose a profile.",
        details: null,
        exitCode: 1,
      });
    },
  );

  // A person's own sign-in sends a message to a chat closed to people: the
  // host answers the chat stream's own codes and sentences, and the CLI shows
  // the sentence as an expected refusal (exit 1), not as a CLI defect.
  it.each([
    {
      wire: "AGENT_CHAT_READ_ONLY" as const,
      message:
        "Agents take their work from their bot. Message the bot instead.",
    },
    {
      wire: "CHAT_BEING_UPDATED" as const,
      message: "This chat is read-only until its update finishes.",
    },
    {
      wire: "CHAT_NOT_CHECKED" as const,
      message: "We couldn't finish checking this chat. It's read-only for now.",
    },
    {
      wire: "CHAT_KIND_CONFLICT" as const,
      message:
        "This chat's kind conflicts with the cloud record. It's read-only until resolved.",
    },
    {
      wire: "CHAT_ACCESS_UNAVAILABLE" as const,
      message:
        "We couldn't verify access to this chat right now. It's read-only for now.",
    },
    {
      wire: "TASK_MOVING" as const,
      message:
        "This task is moving. You can change it again when the move is done.",
    },
  ])(
    "maps the host's $wire refusal of a person's message to E_CHAT_READ_ONLY with its sentence",
    async ({ wire, message }) => {
      const mapped = await toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: wire,
            message,
            requestId: "r1",
            method: "agent.sendMessage",
            fatalDetails: null,
          }),
        ),
      ).catch((error: unknown) => error);

      expect(mapped).toMatchObject({
        code: CLI_ERROR_CODES.CHAT_READ_ONLY,
        message: `traycer: ${message}`,
        details: null,
        exitCode: 1,
      });
      expect(CLI_ERROR_CODES.CHAT_READ_ONLY).toBe("E_CHAT_READ_ONLY");
      expect(EXPECTED_CLI_ERROR_CODES.has(CLI_ERROR_CODES.CHAT_READ_ONLY)).toBe(
        true,
      );
    },
  );

  it("keeps the sentence of the same refusal narrowed to RPC_ERROR by an older client, as an unexpected error with no stack", async () => {
    const message = "This chat is read-only until its update finishes.";
    const mapped = await toAgentCliError(
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message,
          requestId: "r1",
          method: "agent.sendMessage",
          fatalDetails: null,
        }),
      ),
    ).catch((error: unknown) => error);

    expect(mapped).toMatchObject({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message,
      details: null,
      exitCode: 1,
    });
    expect(Object.keys(mapped as object)).not.toContain("stack");
  });

  // Control: an RPC_ERROR whose message is not a profile-selection refusal
  // stays UNEXPECTED and captured, so a host-side request-validation defect
  // is still reported.
  it("keeps an RPC_ERROR with a params-validation message as a captured UNEXPECTED", async () => {
    const mapped = await toAgentCliError(
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Invalid params for agent.sendMessage: profile: Required",
          requestId: "r1",
          method: "agent.sendMessage",
          fatalDetails: null,
        }),
      ),
    ).catch((error: unknown) => error);
    expect(mapped).toMatchObject({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message: "Invalid params for agent.sendMessage: profile: Required",
    });
    expect(EXPECTED_CLI_ERROR_CODES.has(CLI_ERROR_CODES.UNEXPECTED)).toBe(
      false,
    );
  });

  // TRAYCER-CLI-P: a provider the person turned off in Settings -> Providers.
  // The host refuses a run or launch on it with HTTP 403 and the typed
  // `PROVIDER_DISABLED` code. It is the person's own setting, so the mapped
  // code is an expected one the runner leaves uncaptured, and the host's
  // message (which names the provider and the setting) is kept exactly as the
  // fall-through printed it, with no prefix added. `--json`
  // carries the new code in place of `E_UNEXPECTED`.
  it("maps the host's PROVIDER_DISABLED refusal to E_PROVIDER_DISABLED and keeps its message", async () => {
    const message = "Kilo Code is disabled. Enable it in Settings → Providers.";
    const mapped = await toAgentCliError(
      Promise.reject(
        new HostRpcError({
          code: "PROVIDER_DISABLED",
          message,
          requestId: "r1",
          method: "agent.sendMessage",
          fatalDetails: null,
        }),
      ),
    ).catch((error: unknown) => error);
    expect(mapped).toMatchObject({
      code: "E_PROVIDER_DISABLED",
      message,
      details: null,
      exitCode: 1,
    });
    expect(EXPECTED_CLI_ERROR_CODES.has("E_PROVIDER_DISABLED")).toBe(true);
  });

  // The team-transfer refusals reach the CLI as typed wire codes through
  // `callHostRpc`. Each ends as its own expected CLI code with a fixed,
  // actionable message: the host's raw text may name the caller's account, so
  // it is never passed through to the message, the details or the log.
  it.each([
    {
      wire: "E_ENVIRONMENT_NOT_A_MEMBER" as const,
      cli: CLI_ERROR_CODES.ENVIRONMENT_NOT_A_MEMBER,
      message: "Join the team before adding this computer.",
    },
    {
      wire: "E_ENVIRONMENT_SEAT_NOT_ACCEPTED" as const,
      cli: CLI_ERROR_CODES.ENVIRONMENT_SEAT_NOT_ACCEPTED,
      message: "Accept your team invitation before adding this computer.",
    },
    {
      wire: "E_ENVIRONMENT_SEAT_WITHOUT_WRITE" as const,
      cli: CLI_ERROR_CODES.ENVIRONMENT_SEAT_WITHOUT_WRITE,
      message: "Ask a team admin for permission to add computers.",
    },
    {
      wire: "E_HOST_IS_SANDBOX" as const,
      cli: CLI_ERROR_CODES.HOST_IS_SANDBOX,
      message:
        "A sandbox cannot be given to a team. Run this command on the computer you want to add.",
    },
    {
      wire: "E_HOST_IN_ANOTHER_TEAM" as const,
      cli: CLI_ERROR_CODES.HOST_IN_ANOTHER_TEAM,
      message:
        "Claim this computer from its current team before adding it to another.",
    },
  ])(
    "maps the host's $wire refusal to an expected CLI code with a fixed message that omits the host's text",
    async ({ wire, cli, message }) => {
      const hostText =
        "refused for user 11111111-2222-3333-4444-555555555555 (someone@example.test) on team 99999999-8888-7777-6666-555555555555";
      requestMock.mockRejectedValue(
        new HostRpcError({
          code: wire,
          message: hostText,
          requestId: "r1",
          method: METHOD,
          fatalDetails: null,
        }),
      );

      const mapped = await toAgentCliError(
        callHostRpc(METHOD, {
          epicId: "e",
          senderAgentId: "agent-1",
          scope: "user",
        }),
      ).catch((error: unknown) => error);

      expect(mapped).toMatchObject({
        code: cli,
        message,
        details: null,
        exitCode: 1,
      });
      expect(EXPECTED_CLI_ERROR_CODES.has(cli)).toBe(true);
      const surfaced = JSON.stringify([mapped, loggerMock.warn.mock.calls]);
      expect(surfaced).not.toContain("11111111-2222");
      expect(surfaced).not.toContain("someone@example.test");
      expect(surfaced).not.toContain("99999999-8888");
    },
  );

  // The arm keys on the typed wire code, never on the host's wording: the same
  // sentence arriving as an untyped `RPC_ERROR` stays a captured defect.
  it("keeps an untyped RPC_ERROR as UNEXPECTED even when its text reads like a disabled provider", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: "RPC_ERROR",
            message:
              "Kilo Code is disabled. Enable it in Settings → Providers.",
            requestId: "r1",
            method: "agent.sendMessage",
            fatalDetails: null,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message: "Kilo Code is disabled. Enable it in Settings → Providers.",
      details: null,
    });
    expect(EXPECTED_CLI_ERROR_CODES.has(CLI_ERROR_CODES.UNEXPECTED)).toBe(
      false,
    );
  });

  // A PLAIN `HostTransportFailureError` is the one shape the transport builds
  // after the request frame went out with nothing making a replay safe
  // (`requestSent && !requestReplaySafe`): the host may have carried the call
  // out and answered into a connection that was already gone. It must NOT
  // share HOST_UNREACHABLE, whose meaning is that nothing happened and the
  // command can simply be run again - that reading is what made callers resend
  // a message the host had already delivered. The transport's own message is
  // kept and the guidance is appended to it.
  it("maps a plain HostTransportFailureError to HOST_REQUEST_OUTCOME_UNKNOWN and says the request was sent", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "WebSocket frame timed out after 15000ms",
            requestId: "r1",
            method: METHOD,
            fatalDetails: null,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message:
        "traycer: WebSocket frame timed out after 15000ms - the request was sent and the host may have carried it out; check before sending it again.",
      details: null,
      exitCode: 1,
    });
  });

  // `replaySafetyFromKey: false` is the transport's statement that nothing was
  // dispatched, which is what HOST_UNREACHABLE means. `true` is a keyed request
  // that was already sent: a rerun of the command mints a new key, so the host
  // deduplicates nothing and the outcome stays unknown.
  it("keeps an unkeyed RetryableTransportError on HOST_UNREACHABLE", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new RetryableTransportError({
            code: "RPC_ERROR",
            message: "WebSocket frame timed out after 15000ms",
            requestId: "r1",
            method: METHOD,
            fatalDetails: null,
            replaySafetyFromKey: false,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      message: "WebSocket frame timed out after 15000ms",
      details: null,
      exitCode: 1,
    });
  });

  it("maps a keyed RetryableTransportError to HOST_REQUEST_OUTCOME_UNKNOWN, because a rerun mints a new key", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new RetryableTransportError({
            code: "RPC_ERROR",
            message: "WebSocket frame timed out after 15000ms",
            requestId: "r1",
            method: METHOD,
            fatalDetails: null,
            replaySafetyFromKey: true,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message:
        "traycer: WebSocket frame timed out after 15000ms - the request was sent and the host may have carried it out; check before sending it again.",
      details: null,
      exitCode: 1,
    });
  });

  it("maps a session closed before the request left to HOST_UNREACHABLE", async () => {
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "r1",
      method: METHOD,
      fatalDetails: null,
    });
    markNeverSent(error);
    await expect(toAgentCliError(Promise.reject(error))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      message: "Remote session is closed",
      details: null,
      exitCode: 1,
    });
  });

  it("maps a plain error marked as sent to HOST_REQUEST_OUTCOME_UNKNOWN", async () => {
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "the session ended with the request pending",
      requestId: "r1",
      method: METHOD,
      fatalDetails: null,
    });
    markMayHaveReachedHost(error);
    await expect(toAgentCliError(Promise.reject(error))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message:
        "traycer: the session ended with the request pending - the request was sent and the host may have carried it out; check before sending it again.",
      details: null,
      exitCode: 1,
    });
  });

  it("keeps a sent request's outcome unknown when a below-floor host reports incompatibility", async () => {
    const metadata = await pidMock(config.environment);
    if (metadata === null) throw new Error("expected a running host");
    pidMock.mockResolvedValue({ ...metadata, version: "1.5.4" });
    const error = new HostRpcError({
      code: "INCOMPATIBLE",
      message: "the session ended with the request pending",
      requestId: "r1",
      method: METHOD,
      fatalDetails: null,
    });
    markMayHaveReachedHost(error);
    requestMock.mockRejectedValue(error);

    await expect(
      toAgentCliError(
        callHostRpc(METHOD, {
          epicId: "e",
          senderAgentId: "agent-1",
          scope: "user",
        }),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message: expect.stringContaining("check before sending it again"),
    });
  });

  it.each([
    [
      "E_HOST_UNREACHABLE",
      CLI_ERROR_CODES.HOST_UNREACHABLE,
      "The target was never reached.",
    ],
    [
      "E_HOST_REQUEST_OUTCOME_UNKNOWN",
      CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      "The request may have reached the target.",
    ],
    [
      "principal_mismatch",
      CLI_ERROR_CODES.FORBIDDEN,
      "The target host belongs to a different principal.",
    ],
    [
      "SANDBOX_FROZEN",
      CLI_ERROR_CODES.SANDBOX_FROZEN,
      "This sandbox is paused because credits ran out.",
    ],
    [
      "SANDBOX_CREDIT_SHORT",
      CLI_ERROR_CODES.SANDBOX_CREDIT_SHORT,
      "The team's allowance does not cover a wake.",
    ],
    [
      "SANDBOX_WAKE_FAILED",
      CLI_ERROR_CODES.SANDBOX_WAKE_FAILED,
      "The sandbox could not be woken.",
    ],
  ] as const)(
    "preserves routed create refusal %s as the matching CLI error",
    async (wireCode, cliCode, message) => {
      await expect(
        toAgentCliError(
          Promise.reject(
            new HostRpcError({
              code: wireCode,
              message,
              requestId: "r-create-route",
              method: "agent.create",
              fatalDetails: null,
            }),
          ),
        ),
      ).rejects.toMatchObject({
        code: cliCode,
        message,
        details: null,
        exitCode: 1,
      });
    },
  );

  // An abort answers the question on its own flag rather than by its class:
  // stopping the wait does not recall a request the host may already be
  // running, while an abort before any send leaves nothing behind.
  it("splits an aborted request by mayHaveDispatched", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new HostRequestAbortedError({
            message: "Host request authority was aborted while open",
            requestId: "r1",
            method: METHOD,
            mayHaveDispatched: true,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      exitCode: 1,
    });
    await expect(
      toAgentCliError(
        Promise.reject(
          new HostRequestAbortedError({
            message: "Host request authority was aborted before dispatch",
            requestId: "r1",
            method: METHOD,
            mayHaveDispatched: false,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      exitCode: 1,
    });
  });

  // Control: a plain HostRpcError with the SAME wire code (RPC_ERROR) that is
  // NOT a transport failure - i.e. the host answered - must still classify as
  // UNEXPECTED. This is the case the class-based check above must not widen.
  it("still maps a plain HostRpcError with code RPC_ERROR to UNEXPECTED", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new HostRpcError({
            code: "RPC_ERROR",
            message: "agent not found",
            requestId: "r1",
            method: METHOD,
            fatalDetails: null,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message: "agent not found",
      details: null,
    });
  });

  // A refusal that ended a retry episode after an earlier attempt may have
  // reached the host arrives wrapped in an unknown-outcome transport failure.
  // Its code still says what to do: an access denial, sanitized, not "host
  // unreachable" with the wrapper's text.
  it("maps a refusal that ended a retry episode by the refusal's code", async () => {
    await expect(
      toAgentCliError(
        Promise.reject(
          new RetryEpisodeOutcomeUnknownError(
            new HostRpcError({
              code: "FORBIDDEN",
              message:
                "user 00000000-0000-0000-0000-000000000000 has no role on task",
              requestId: "r2",
              method: METHOD,
              fatalDetails: null,
            }),
          ),
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.FORBIDDEN,
      message:
        "traycer: access denied for this task - check TRAYCER_EPIC_ID and that you're signed in to the account that owns it. An earlier attempt may have gone through. Check before repeating it.",
      details: null,
    });
  });

  // A later attempt refused before its frame was written still ends the
  // episode. `HOST_UNREACHABLE` would say the host never ran the request;
  // the earlier keyed send may have.
  it("maps a before-send transport refusal that ended a retry episode to HOST_REQUEST_OUTCOME_UNKNOWN", async () => {
    const refusalMessage = "the session was not ready";
    const refusal = transportFailureBeforeSend({
      message: refusalMessage,
      requestId: "r-before-send",
      method: METHOD,
    });
    const keyedDrop = new RetryableTransportError({
      code: "RPC_ERROR",
      message: "connection dropped after dispatch",
      requestId: "r-drop",
      method: METHOD,
      fatalDetails: null,
      replaySafetyFromKey: true,
    });
    const replayMustBeKeyed: boolean[] = [];
    const request = vi
      .fn()
      .mockImplementation(
        (
          _method: string,
          _params: { epicId: string; senderAgentId: string; scope: "user" },
          options: HostRequestOptions,
        ) => {
          replayMustBeKeyed.push(options.replayMustBeKeyed);
          return Promise.reject(
            replayMustBeKeyed.length === 1 ? keyedDrop : refusal,
          );
        },
      );
    const inner: IHostMessenger<HostRpcRegistry> = {
      request,
      requestWithResponseTimeout: request,
    };
    await expect(
      toAgentCliError(
        createRetryingMessenger(inner, {
          maxRetries: 1,
          initialDelayMs: 0,
          maxDelayMs: 0,
          sleep: () => Promise.resolve(),
          random: () => 0,
        }).request(
          METHOD,
          { epicId: "e", senderAgentId: "agent-1", scope: "user" },
          {
            idempotencyKey: "create-1",
            authority: {
              endpoint: {
                hostId: "d1",
                websocketUrl: "ws://127.0.0.1:9/rpc",
              },
              bearer: {
                identity: { userId: "u1" },
                getBearerToken: () => "token",
              },
              abortSignal: new AbortController().signal,
            },
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
          },
        ),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message: `${refusalMessage} An earlier attempt may have gone through. Check before repeating it.`,
      details: null,
      exitCode: 1,
    });
    expect(replayMustBeKeyed).toEqual([false, true]);
  });
});

const COMMANDS_DIR = join(__dirname, "..", "..", "commands");

describe("the pre-work gate's budget", () => {
  const BUDGET_MS = 300;

  /**
   * One call for `agent.list` on host `d1` with a `BUDGET_MS` budget, settled
   * with its error, if any. Its request, once written, is answered with no
   * agents.
   */
  function callWithTheBudget(): Promise<{ readonly error: unknown }> {
    requestMock.mockResolvedValue({ agents: [] });
    return callHostRpcAtResolvedEndpoint(
      METHOD,
      { epicId: "e", senderAgentId: "agent-1", scope: "user" },
      { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
      {
        token: person.signIn,
        authnBaseUrl: "https://authn.test",
        userId: person.userId,
      },
      {
        responseTimeoutMs: BUDGET_MS,
        requiredHostMethodVersion: null,
        signal: null,
        failFast: false,
        reauthenticate: "always",
        idempotencyKey: null,
      },
    ).then(
      (): { readonly error: unknown } => ({ error: null }),
      (error: unknown): { readonly error: unknown } => ({ error }),
    );
  }

  /**
   * A held token that ran out, a mint refused with 401, and the gate's adopting
   * read of the store held past the call's budget. The hold is a test seam for
   * ordering, not a production wait: in production the adopting read takes no
   * lock (`adoptStoredSignIn` -> `read()`, two lock-free file reads), so it
   * lands at once. What the call does must not depend on when it lands.
   */
  async function callWithTheGateReadHeldPastTheBudget(held: boolean): Promise<{
    readonly error: unknown;
    readonly requestsBeforeTheReadLanded: number;
  }> {
    let readReached = (): void => undefined;
    const gateRead = new Promise<void>((resolve) => {
      readReached = resolve;
    });
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (held) readHold.current = { reached: readReached, release: released };
    const settled = callWithTheBudget();
    try {
      let callEnded = false;
      void settled.then(() => {
        callEnded = true;
      });
      if (held)
        expect(
          await Promise.race([
            gateRead.then(() => "the gate made its adopting read"),
            settled.then(() => "the call ended"),
          ]),
        ).toBe("the gate made its adopting read");
      // The read stays held until the budget has passed, then lands late.
      await new Promise((resolve) => setTimeout(resolve, BUDGET_MS + 200));
      if (held) expect(callEnded).toBe(false);
      const requestsBeforeTheReadLanded = requestMock.mock.calls.length;
      release();
      return { ...(await settled), requestsBeforeTheReadLanded };
    } finally {
      release();
      await settled;
    }
  }

  /** How many times the blocked-call ending was logged (once per ending). */
  function blockedCallsLogged(): number {
    return [
      loggerMock.debug,
      loggerMock.info,
      loggerMock.warn,
      loggerMock.error,
    ].reduce(
      (count, log) =>
        count +
        log.mock.calls.filter(
          (logged) => logged[0] === "Host RPC blocked: no host-only token",
        ).length,
      0,
    );
  }

  it.each([
    ["held past the call's budget", true],
    ["landing in time", false],
  ] as const)(
    "ends E_AUTH_REJECTED with the login line and writes no request when a failed mint's gate read is %s: the same ending either way, logged once",
    async (_when, held) => {
      await holdRanOutHostToken();
      // The mint is refused and so is its refresh.
      fetchMock.mockResolvedValue(new Response("", { status: 401 }));
      rotateMock.mockResolvedValue({
        outcome: "refresh-rejected-credential",
        credentials: null,
        rejection: null,
        diskPressure: null,
      });

      const outcome = await callWithTheGateReadHeldPastTheBudget(held);

      expect(outcome.error).toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message:
          "The stored credential was rejected. Run `traycer login` to re-authenticate.",
      });
      // Nothing was written before the read landed, and nothing after it.
      expect(outcome.requestsBeforeTheReadLanded).toBe(0);
      expect(requestMock).not.toHaveBeenCalled();
      expect(blockedCallsLogged()).toBe(1);
    },
  );

  it("writes the request once and completes, with no login line, when the same mint's refresh succeeds: the gate is never asked", async () => {
    await holdRanOutHostToken();
    // The first mint is refused; the sign-in's refresh succeeds, and the mint
    // asked again with the refreshed sign-in is answered.
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            session_grant: "host-token-2",
            session_grant_expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    rotateMock.mockResolvedValue({
      outcome: "applied",
      credentials: {
        ...credentialsFor(
          bearerForFamily("refreshed-sign-in", personFamilyId()),
        ),
        refreshToken: "tok-2-refresh",
      },
      rejection: null,
      diskPressure: "clear",
    });
    // The mint is answered within the call's budget, which is what this case
    // names. With the budget's timer faked it never fires, so a slow machine
    // cannot pass the budget first: the call would then go with the held token
    // and the abandoned mint's verdict would ask the gate.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const outcome = await callWithTheBudget();

      expect(outcome.error).toBeNull();
      expect(gateHooks.refusalEnding.calls).toBe(0);
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(blockedCallsLogged()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes with what is held, ends with no blocked-call ending and logs none, when a host refusal arrives after the clock passed the budget and the budget timer has not fired", async () => {
    await holdRanOutHostToken();
    // Authn did not answer the mint, so the held token is presentable; the
    // gate's verdict on that failed mint is a refusal that ends the command.
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    gateHooks.refusalEnding.answer = {
      kind: "host-refusal",
      failure: { kind: "not-a-member" },
    };
    const gate = (() => {
      let release = (): void => undefined;
      gateHooks.refusalEnding.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { release };
    })();
    requestMock.mockResolvedValue({ agents: [] });
    // Only the clock is under the test's hand: no timer runs unless it is told to.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The call's budget timer is faked and never fires, so the cleanup ends the call itself.
    const caller = new AbortController();
    const settled = callHostRpcAtResolvedEndpoint(
      METHOD,
      { epicId: "e", senderAgentId: "agent-1", scope: "user" },
      { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
      {
        token: person.signIn,
        authnBaseUrl: "https://authn.test",
        userId: person.userId,
      },
      {
        responseTimeoutMs: BUDGET_MS,
        requiredHostMethodVersion: null,
        signal: caller.signal,
        failFast: false,
        reauthenticate: "always",
        idempotencyKey: null,
      },
    ).then(
      (): { readonly error: unknown } => ({ error: null }),
      (error: unknown): { readonly error: unknown } => ({ error }),
    );
    try {
      // The verdict is held once the call asks for it. Waiting for that is a
      // yield to the real event loop (`setImmediate` is not faked), not a sleep.
      // Bounded on the real clock: `performance` is not faked either.
      const askBy = performance.now() + 2_000;
      while (gateHooks.refusalEnding.calls === 0) {
        if (performance.now() > askBy)
          throw new Error(
            "the call never asked for the refusal-ending verdict",
          );
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(requestMock).not.toHaveBeenCalled();
      // The clock passes the call's budget; its timer has not fired.
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      vi.setSystemTime(Date.now() + BUDGET_MS + 1);
      gate.release();
      const outcome = await settled;

      // The call went with what it held, and the clock decided it.
      expect(outcome.error).toBeNull();
      expect(presentedHostTokens).toEqual(["ran-out"]);
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(blockedCallsLogged()).toBe(0);
    } finally {
      gate.release();
      caller.abort();
      vi.useRealTimers();
      // Bounded on the real clock: a call stuck in its sign-in load does not honour the abort.
      let bound: NodeJS.Timeout | undefined;
      await Promise.race([
        settled,
        new Promise<void>((resolve) => {
          bound = setTimeout(resolve, 2_000);
        }),
      ]);
      clearTimeout(bound);
    }
  });
});

describe("a caller that has given up", () => {
  // The call's own ending when its caller gives up: the client's abort error.
  const ABORT_ENDING = { name: "HostRequestAbortedError" };
  const BUDGET_MS = 7_777;

  /** The host refuses the held token with a typed `token_expired`. */
  function expiredRefusal(): HostRpcError {
    return new HostRpcError({
      code: "UNAUTHORIZED",
      message: "expired",
      requestId: "r1",
      method: METHOD,
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: "expired",
        incompatibleMethods: null,
        upgradeGuidance: null,
        doorReason: "token_expired",
      },
    });
  }

  async function holdValidHostToken(): Promise<void> {
    await holdHostToken("d1", "held-host-token", Date.now() + 10 * 60_000);
  }

  /** The mint is refused and so is the sign-in's refresh: the gate would end the call. */
  function mintFailsForTheSignIn(): void {
    fetchMock.mockResolvedValue(new Response("", { status: 401 }));
    rotateMock.mockResolvedValue({
      outcome: "refresh-rejected-credential",
      credentials: null,
      rejection: null,
      diskPressure: null,
    });
  }

  function call(signal: AbortSignal | null, budgetMs: number | null) {
    return callHostRpcAtResolvedEndpoint(
      METHOD,
      { epicId: "e", senderAgentId: "agent-1", scope: "user" },
      { hostId: "d1", websocketUrl: "ws://127.0.0.1:9/rpc" },
      {
        token: person.signIn,
        authnBaseUrl: "https://authn.test",
        userId: person.userId,
      },
      {
        responseTimeoutMs: budgetMs,
        requiredHostMethodVersion: null,
        signal,
        failFast: false,
        reauthenticate: "always",
        idempotencyKey: null,
      },
    ).then(
      (): { readonly error: unknown } => ({ error: null }),
      (error: unknown): { readonly error: unknown } => ({ error }),
    );
  }

  /** Settles with `null` when `settled` has not settled within `ms`. */
  async function within<T>(settled: Promise<T>, ms: number): Promise<T | null> {
    return Promise.race([
      settled,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
    ]);
  }

  function heldGate(): { readonly release: () => void } {
    let release = (): void => undefined;
    gateHooks.refusalEnding.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { release };
  }

  const NOT_A_MEMBER = {
    kind: "host-refusal",
    failure: { kind: "not-a-member" },
  } as const;

  it("an abort during the pre-work verdict ends the call at once with the caller's own abort; a verdict arriving later changes nothing", async () => {
    await holdRanOutHostToken();
    mintFailsForTheSignIn();
    const gate = heldGate();
    gateHooks.refusalEnding.answer = NOT_A_MEMBER;
    requestMock.mockImplementation(
      async (_m: string, _p: unknown, sent: { signal?: AbortSignal }) => {
        sent.signal?.throwIfAborted();
        throw new Error("the request was written");
      },
    );
    const caller = new AbortController();

    const settled = call(caller.signal, null);
    try {
      await vi.waitFor(() =>
        expect(gateHooks.refusalEnding.calls).toBeGreaterThan(0),
      );
      caller.abort();
      const outcome = await within(settled, 1_000);

      expect(outcome).not.toBeNull();
      expect(outcome?.error).toMatchObject(ABORT_ENDING);
      expect(requestMock).not.toHaveBeenCalled();
      // The verdict that lands after the abort replaces nothing.
      gate.release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(outcome?.error).toMatchObject(ABORT_ENDING);
      expect(requestMock).not.toHaveBeenCalled();
    } finally {
      gate.release();
      caller.abort();
      await settled;
    }
  });

  it("an abort during the exit's sign-in rejection read ends the call at once with the call's own error; a later answer changes nothing", async () => {
    await holdValidHostToken();
    const refusal = expiredRefusal();
    requestMock.mockRejectedValue(refusal);
    let release = (): void => undefined;
    gateHooks.signInRejection.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const caller = new AbortController();

    const settled = call(caller.signal, null);
    try {
      await vi.waitFor(() =>
        expect(gateHooks.signInRejection.calls).toBeGreaterThan(0),
      );
      caller.abort();
      const outcome = await within(settled, 1_000);

      expect(outcome).not.toBeNull();
      expect(outcome?.error).toBe(refusal);
      expect(outcome?.error).not.toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
      });
      expect(String((outcome?.error as Error).message)).not.toContain(
        "traycer login",
      );
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(outcome?.error).toBe(refusal);
      expect(String((outcome?.error as Error).message)).not.toContain(
        "traycer login",
      );
    } finally {
      release();
      caller.abort();
      await settled;
    }
  });

  it("an abort during the exit's refusal-ending read ends the call at once with the call's own error; a later verdict changes nothing", async () => {
    await holdValidHostToken();
    const refusal = expiredRefusal();
    // The refusal is reported as evidence while the request fails.
    requestMock.mockImplementation(async () => {
      for (const listener of gateHooks.listeners)
        listener({ hostId: "d1" } as never);
      throw refusal;
    });
    const gate = heldGate();
    gateHooks.refusalEnding.answer = NOT_A_MEMBER;
    const caller = new AbortController();

    const settled = call(caller.signal, null);
    try {
      await vi.waitFor(() =>
        expect(gateHooks.refusalEnding.calls).toBeGreaterThan(0),
      );
      caller.abort();
      const outcome = await within(settled, 1_000);

      expect(outcome).not.toBeNull();
      expect(outcome?.error).toBe(refusal);
      gate.release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(outcome?.error).toBe(refusal);
    } finally {
      gate.release();
      caller.abort();
      await settled;
    }
  });

  it("leaves no timer pending after an abort wins the pre-work race", async () => {
    await holdRanOutHostToken();
    mintFailsForTheSignIn();
    const gate = heldGate();
    try {
      requestMock.mockImplementation(
        async (_m: string, _p: unknown, sent: { signal?: AbortSignal }) => {
          sent.signal?.throwIfAborted();
          throw new Error("the request was written");
        },
      );
      const started: unknown[] = [];
      const cleared = new Set<unknown>();
      const realSetTimeout = globalThis.setTimeout;
      const realClearTimeout = globalThis.clearTimeout;
      const setTimeoutSpy = vi
        .spyOn(globalThis, "setTimeout")
        .mockImplementation(((
          handler: Parameters<typeof setTimeout>[0],
          ms: number | undefined,
          ...rest: unknown[]
        ) => {
          const id = realSetTimeout(handler, ms, ...rest);
          // The budget is the only timer asked for this many milliseconds.
          if (ms === BUDGET_MS) started.push(id);
          return id;
        }) as typeof setTimeout);
      const clearTimeoutSpy = vi
        .spyOn(globalThis, "clearTimeout")
        .mockImplementation(((id: Parameters<typeof clearTimeout>[0]) => {
          cleared.add(id);
          realClearTimeout(id);
        }) as typeof clearTimeout);
      try {
        const caller = new AbortController();
        const settled = call(caller.signal, BUDGET_MS);
        await vi.waitFor(() =>
          expect(gateHooks.refusalEnding.calls).toBeGreaterThan(0),
        );
        caller.abort();
        await within(settled, 1_000);
        expect(started.length).toBeGreaterThan(0);
        expect(started.filter((id) => !cleared.has(id))).toEqual([]);
      } finally {
        setTimeoutSpy.mockRestore();
        clearTimeoutSpy.mockRestore();
      }
    } finally {
      gate.release();
    }
  });

  it("a verdict that settled before the abort wins: the call ends with the gate's ending, and nothing is written", async () => {
    await holdRanOutHostToken();
    mintFailsForTheSignIn();
    gateHooks.refusalEnding.answer = NOT_A_MEMBER;
    requestMock.mockImplementation(
      async (_m: string, _p: unknown, sent: { signal?: AbortSignal }) => {
        sent.signal?.throwIfAborted();
        throw new Error("the request was written");
      },
    );
    const caller = new AbortController();
    // The caller gives up just after the verdict was given.
    gateHooks.refusalEnding.afterAnswer = () => {
      setTimeout(() => caller.abort(), 0);
    };

    const outcome = await within(call(caller.signal, null), 2_000);

    expect(outcome?.error).toMatchObject({
      code: CLI_ERROR_CODES.TEAM_MEMBERSHIP_REQUIRED,
    });
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("an abort that came first wins: a caller already aborted when the mint fails never enters the gate, and ends with its own abort", async () => {
    await holdRanOutHostToken();
    mintFailsForTheSignIn();
    gateHooks.refusalEnding.answer = NOT_A_MEMBER;
    requestMock.mockImplementation(
      async (_m: string, _p: unknown, sent: { signal?: AbortSignal }) => {
        sent.signal?.throwIfAborted();
        throw new Error("the request was written");
      },
    );
    const caller = new AbortController();
    caller.abort();

    const outcome = await within(call(caller.signal, null), 2_000);

    expect(outcome?.error).toMatchObject(ABORT_ENDING);
    expect(gateHooks.refusalEnding.calls).toBe(0);
  });
});

describe("callHostRpcAtResolvedEndpoint", () => {
  it("sends on the endpoint and sign-in it is handed, with the dispatch's key and floor", async () => {
    requestMock.mockResolvedValue({ agents: [] });
    const params = {
      epicId: "e",
      senderAgentId: "agent-1",
      scope: "user" as const,
    };
    const floor = {
      method: "epic.create",
      version: { major: 1, minor: 1 },
    };
    // The handed sign-in is another person's: the file holds that person.
    await writeCredentialsFile(
      cliCredentialsPath(config.environment),
      { ...signedIn(), user: { id: "u-p", email: "p@b.c", name: "P" } },
      0,
    );
    await callHostRpcAtResolvedEndpoint(
      METHOD,
      params,
      { hostId: "preflighted", websocketUrl: "ws://127.0.0.1:7/rpc" },
      { token: "tok-p", authnBaseUrl: "https://authn.test", userId: "u-p" },
      {
        responseTimeoutMs: null,
        requiredHostMethodVersion: floor,
        signal: null,
        failFast: false,
        reauthenticate: "always",
        idempotencyKey: "task-1",
      },
    );
    // Nothing is re-resolved: a host restarted after the caller's preflight
    // fails this call rather than receiving it under a fresh read.
    expect(resolveAuthMock).not.toHaveBeenCalled();
    expect(pidMock).not.toHaveBeenCalled();
    expect(requestMock).toHaveBeenCalledWith(
      METHOD,
      params,
      expect.objectContaining({
        idempotencyKey: "task-1",
        requiredHostMethodVersion: floor,
        authority: expect.objectContaining({
          endpoint: {
            hostId: "preflighted",
            websocketUrl: "ws://127.0.0.1:7/rpc",
          },
          bearer: expect.objectContaining({ identity: { userId: "u-p" } }),
        }),
      }),
    );
  });
});

describe("canonicalResponseSchemaFor", () => {
  it("returns exactly the registry's latest contract response schema for a spread of methods", () => {
    const methods: ReadonlyArray<keyof typeof hostRpcRegistry & string> = [
      "worktree.listAllForHost",
      "terminal.list",
      "agent.getProviderProfileRateLimits",
      "agent.list",
    ];
    for (const method of methods) {
      expect(canonicalResponseSchemaFor(method)).toBe(
        getLatestContract(hostRpcRegistry[method], undefined).responseSchema,
      );
    }
  });

  it("agrees with the concrete canonical schemas the fixed call sites parse against", () => {
    expect(canonicalResponseSchemaFor("worktree.listAllForHost")).toBe(
      worktreeListAllForHostResponseSchemaV16,
    );
    expect(canonicalResponseSchemaFor("terminal.list")).toBe(
      listTerminalsResponseSchemaV23,
    );
    // v8.0, not v7.0: the 1.5.1 tags shipped the v7.0 line, so it is frozen
    // against `providerRateLimitsSchemaV151` and v8.0 is open over the live
    // union (the Kimi arm) - the same move traycerai/traycer#1808 made for
    // `cli-v1.3.0`. This pin moving is the intended consequence of a freeze -
    // what must NOT happen is the call site staying on v7.0 while this pin
    // moves, which is why the two are asserted apart.
    expect(
      canonicalResponseSchemaFor("agent.getProviderProfileRateLimits"),
    ).toBe(agentGetProviderProfileRateLimitsResponseSchemaV8);
    // And the line the release froze is now demonstrably NOT canonical.
    expect(
      canonicalResponseSchemaFor("agent.getProviderProfileRateLimits"),
    ).not.toBe(agentGetProviderProfileRateLimitsResponseSchemaV7);
  });
});

describe("parseCanonicalHostResponse", () => {
  it("returns the parsed data on the canonical-pairing happy path", () => {
    const value = {
      rateLimits: { provider: "codex", available: false, reason: "timeout" },
      usageUpdatedAt: null,
    };
    const parsed = parseCanonicalHostResponse(
      "agent.getProviderProfileRateLimits",
      agentGetProviderProfileRateLimitsResponseSchemaV8,
      value,
    );
    expect(parsed).toEqual(value);
  });

  // This is the one case the type system cannot catch: `...Schema` (no version
  // suffix) ranges over the same live `providerRateLimitsSchema` as the head
  // `...SchemaV6`, so it is STRUCTURALLY IDENTICAL to canonical, satisfies
  // `ZodType<ResponseOfMethod<...>>`, and compiles at any call site - while
  // being a DIFFERENT object that is canonical for nothing.
  //
  // That is precisely the drift a freeze creates, and it is not hypothetical:
  // `cli-v1.3.0` froze the v5.0 line and the call site in
  // `agent-profile-rate-limits.ts` was still pinned to `...SchemaV5`, which
  // would have strict-decoded a v6.0 response and silently dropped
  // `antigravity`. Only the runtime identity check in
  // `assertCanonicalResponseSchema` catches it; a type-level assertion passes
  // both the stale pin and this call unchanged.
  //
  // Keeping the base alias distinct from the head is therefore deliberate -
  // it is this test's only falsifying fixture. If a future change collapses
  // them, this test has nothing left to prove and must be given a fresh
  // structurally-identical object rather than deleted.
  it("throws when handed a schema that is structurally identical to canonical but not the same object (the runtime backstop)", () => {
    const value = {
      rateLimits: { provider: "codex", available: false, reason: "timeout" },
      usageUpdatedAt: null,
    };
    // Sanity: the base alias really does accept the same payload as V5 today -
    // otherwise this test would be catching a type/shape bug, not the
    // identity backstop it exists to prove.
    expect(
      agentGetProviderProfileRateLimitsResponseSchema.safeParse(value).success,
    ).toBe(true);
    expect(() =>
      parseCanonicalHostResponse(
        "agent.getProviderProfileRateLimits",
        agentGetProviderProfileRateLimitsResponseSchema,
        value,
      ),
    ).toThrow(/non-canonical response schema/);
  });
});

describe("versioned stream frame schemas in commands", () => {
  // A hand-picked `*ServerFrameSchemaV<N>` can fall behind the registry's
  // canonical latest and silently strip a later minor's optional fields, which
  // a `ZodType<...>` compile-time constraint would not reject. A command that
  // needs one pairs it with an identity assertion like the suites below.
  it("scans commands/*.ts for hand-picked ServerFrameSchemaV<N> usage", () => {
    const versionedFrameSchemaPattern = /[A-Za-z]+ServerFrameSchemaV\d+/;
    const offenders: string[] = [];
    for (const file of readdirSync(COMMANDS_DIR)) {
      if (!file.endsWith(".ts")) continue;
      const source = readFileSync(join(COMMANDS_DIR, file), "utf8");
      if (versionedFrameSchemaPattern.test(source)) offenders.push(file);
    }
    expect(
      offenders,
      `${offenders.join(", ")} reference a versioned *ServerFrameSchemaV<N> ` +
        "directly. Confirm it is the registry's canonical latest for that " +
        "stream method with an identity assertion in this file.",
    ).toEqual([]);
  });
});

describe("canonical stream frame pairing (browser screencast)", () => {
  it("browserScreencastServerFrameSchema is the canonical serverFrameSchema for browser.screencast", () => {
    expect(
      latestStreamServerFrameSchema(
        hostStreamRpcRegistry["browser.screencast"],
      ),
    ).toBe(browserScreencastServerFrameSchema);
  });
});

describe("canonical stream frame pairing (simulator streams)", () => {
  // The shared `simulator-*-stream-client.ts` wrappers parse with these two
  // explicit versioned schemas (sessions `V11`, stream `V10`); a later minor
  // that leaves them behind would silently strip its new keys
  // (`protocol/README.md`, "Opening a new minor on a stream"), so the pin is
  // held here by identity.
  it("simulatorSessionsServerFrameSchemaV11 is the canonical serverFrameSchema for simulator.sessions", () => {
    expect(
      latestStreamServerFrameSchema(
        hostStreamRpcRegistry["simulator.sessions"],
      ),
    ).toBe(simulatorSessionsServerFrameSchemaV11);
  });

  it("simulatorStreamServerFrameSchemaV10 is the canonical serverFrameSchema for simulator.stream", () => {
    expect(
      latestStreamServerFrameSchema(hostStreamRpcRegistry["simulator.stream"]),
    ).toBe(simulatorStreamServerFrameSchemaV10);
  });
});

describe("canonical stream frame pairing (artifact stream)", () => {
  it("artifactSubscribeServerFrameSchemaV110 is the canonical serverFrameSchema for artifact.subscribe", () => {
    expect(
      latestStreamServerFrameSchema(
        hostStreamRpcRegistry["artifact.subscribe"],
      ),
    ).toBe(artifactSubscribeServerFrameSchemaV110);
  });
});

describe("canonical stream frame pairing (notification feeds)", () => {
  it("hostNotificationsSubscribeServerFrameSchemaV112 is the canonical serverFrameSchema for host.notifications.feed.subscribe", () => {
    expect(
      latestStreamServerFrameSchema(
        hostStreamRpcRegistry["host.notifications.feed.subscribe"],
      ),
    ).toBe(hostNotificationsSubscribeServerFrameSchemaV112);
  });

  it("hostNotificationsCloudFeedSubscribeServerFrameSchemaV117 is the canonical serverFrameSchema for host.notifications.cloudFeed.subscribe", () => {
    expect(
      latestStreamServerFrameSchema(
        hostStreamRpcRegistry["host.notifications.cloudFeed.subscribe"],
      ),
    ).toBe(hostNotificationsCloudFeedSubscribeServerFrameSchemaV117);
  });
});
