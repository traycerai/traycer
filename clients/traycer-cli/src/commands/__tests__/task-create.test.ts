/**
 * `traycer task create`: the request it states to `epic.create`, the refusals
 * that create nothing, and the `--idempotency-key` record that keeps a retried
 * or doubled run from starting a second Task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEpicRequestSchemaV13,
  type EpicCreateIntentStep,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  clientFrameSchema,
  type SchemaVersion,
} from "@traycer/protocol/framework";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import { getLatestContract } from "@traycer/protocol/framework/versioned-rpc";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/foundation";
import {
  markMayHaveReachedHost,
  markNeverSent,
  mayHaveReachedHost,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { WebSocketLike } from "../../../../shared/host-transport/ws-factory";
import { buildTaskCreateCommand } from "../task-create";
import { resolveHostAuth } from "../../internal/host-auth";
import {
  callHostRpcAtResolvedEndpoint,
  parseUserInput,
  resolveEndpoint,
} from "../../internal/host-rpc";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "../../../../shared/host-transport/host-messenger";
import { RetryEpisodeOutcomeUnknownError } from "../../../../shared/host-transport/retrying-messenger";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { runCommandWithExit, type CommandContext } from "../../runner/runner";
import * as stdWrite from "../../runner/std-write";
import { noopLogger } from "../../logger";
import type { HostTokenTable } from "../../../../shared/auth/host-token-store";
import {
  taskCreateKeyRecordPath,
  writeTaskCreateKey,
} from "../../store/task-create-keys";
import {
  nextCasePerson,
  type CasePerson,
} from "../../internal/__tests__/case-person-test-support";

const keysDir = vi.hoisted(() => ({ current: "" }));
const fetchMock = vi.hoisted(() => vi.fn());
const heldTokens = vi.hoisted(() => ({ table: new Map() as HostTokenTable }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => keysDir.current || actual.homedir(),
  };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliTaskCreateKeysDir: () => keysDir.current };
});

vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: vi.fn() }));

// The real send path, kept so a test can run a create through the real
// retrying and auth-aware messengers with only the socket mocked.
const realSend = vi.hoisted(() => ({
  call: null as
    | null
    | typeof import("../../internal/host-rpc").callHostRpcAtResolvedEndpoint,
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  realSend.call = actual.callHostRpcAtResolvedEndpoint;
  return {
    ...actual,
    resolveEndpoint: vi.fn(),
    callHostRpcAtResolvedEndpoint: vi.fn(),
  };
});

const socketRequest = vi.hoisted(() => vi.fn());
const liveHostSocket = vi.hoisted(() => ({
  create: null as null | (() => WebSocketLike),
}));

vi.mock(
  "../../../../shared/host-transport/ws-rpc-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-transport/ws-rpc-client")
      >();
    class StubWsRpcClient {
      private readonly live: InstanceType<typeof actual.WsRpcClient> | null;
      constructor(
        private readonly options: ConstructorParameters<
          typeof actual.WsRpcClient
        >[0],
      ) {
        this.live =
          liveHostSocket.create === null
            ? null
            : new actual.WsRpcClient(options);
      }
      // A real client has written the request frame before any failure that
      // may have reached the host: a send that was acknowledged by no
      // answer, or whose end carries the host's mark. The stub writes that
      // one frame, through the factory it was given, before it rejects as
      // it always did. A refusal before the request is written writes none.
      request = async (
        ...args: Parameters<InstanceType<typeof actual.WsRpcClient>["request"]>
      ): Promise<unknown> => {
        if (this.live !== null) return this.live.request(...args);
        try {
          return await socketRequest(...args);
        } catch (error) {
          if (
            mayHaveReachedHost(error) ||
            (error instanceof RetryableTransportError &&
              error.replaySafetyFromKey)
          )
            this.options.webSocketFactory
              .create("ws://127.0.0.1:9/rpc", "interactive")
              .send(
                JSON.stringify({
                  kind: "request",
                  requestId: "req-a",
                  method: "epic.create",
                  schemaVersion: 1,
                  params: {},
                }),
              );
          throw error;
        }
      };
      // The CLI finally calls this after every real send. A missing method
      // throws and replaces the call's result.
      releaseIdleLocalSessions(): void {
        this.live?.releaseIdleLocalSessions();
      }
    }
    return {
      ...actual,
      WsRpcClient: StubWsRpcClient,
    };
  },
);

// The socket the stub client's frame is written to: it keeps nothing, unless a
// case installs a live host socket for the real WsRpcClient.
vi.mock("../../../../shared/host-transport/whatwg-ws-factory", () => {
  const factory = () => ({
    create: (): WebSocketLike =>
      liveHostSocket.create !== null
        ? liveHostSocket.create()
        : {
            onopen: null,
            onmessage: null,
            onerror: null,
            onclose: null,
            dialStarted: Promise.resolve(),
            send: () => undefined,
            close: () => undefined,
          },
  });
  return {
    createWhatwgWebSocketFactory: factory,
    createWhatwgWebSocketFactoryWith: () => factory(),
  };
});

// The host-only tokens held on this machine; a test seeds one to be presented by the first dial.
vi.mock("../../../../shared/auth/host-token-file", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/host-token-file")
    >();
  return {
    ...actual,
    ...(
      await import("../../internal/__tests__/host-token-file-test-support")
    ).hostTokenFileOver({
      load: async () => heldTokens.table,
      update: async (
        change: (table: HostTokenTable) => HostTokenTable,
      ): Promise<HostTokenTable> => {
        heldTokens.table = change(heldTokens.table);
        return heldTokens.table;
      },
    }),
  };
});
vi.mock("@traycer/protocol/config/credentials", async (importOriginal) =>
  (
    await import("../../internal/__tests__/host-token-file-test-support")
  ).credentialsHolding(
    await importOriginal<
      typeof import("@traycer/protocol/config/credentials")
    >(),
    () => person.userId,
  ),
);

const storeRotate = vi.hoisted(() => vi.fn());
// The store's `read` serves what its `rotate` landed once it has answered, and
// before that the signed-in credentials the case starts with: the adopting read
// after a landed save installs them in the lease.
const landed = vi.hoisted(() => {
  const holder: { credentials: object | null } = { credentials: null };
  return holder;
});
// The person this case signs in as, one no earlier case used: the process-scope
// judge of a sign-in is kept per person.
let person: CasePerson = nextCasePerson();
function signedIn(): object {
  return {
    token: "tok",
    refreshToken: "tok-refresh",
    savedAt: "2026-01-01T00:00:00.000Z",
    user: { id: person.userId, email: "a@b.c", name: "A" },
  };
}

vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return {
    ...actual,
    createCliCredentialsStore: () => ({
      dispose: () => undefined,
      read: async (): Promise<unknown> => landed.credentials ?? signedIn(),
      rotate: async (...args: unknown[]): Promise<unknown> => {
        const result: unknown = await storeRotate(...args);
        const credentials: unknown = Reflect.get(Object(result), "credentials");
        landed.credentials =
          typeof credentials === "object" ? credentials : null;
        return result;
      },
    }),
  };
});

vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return { ...actual, createCliLogger: () => actual.noopLogger };
});

vi.mock("../../store/task-create-keys", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/task-create-keys")>();
  return { ...actual, writeTaskCreateKey: vi.fn(actual.writeTaskCreateKey) };
});

const authMock = vi.mocked(resolveHostAuth);
const endpointMock = vi.mocked(resolveEndpoint);
const rpcMock = vi.mocked(callHostRpcAtResolvedEndpoint);
const writeKeyMock = vi.mocked(writeTaskCreateKey);

let AUTH = {
  token: "tok",
  authnBaseUrl: "https://authn.test",
  userId: person.userId,
};
const ENDPOINT = { hostId: "host-1", websocketUrl: "ws://127.0.0.1:9/rpc" };
const CREATED = { roomInfo: null, task: null, initialTurnStarted: false };

function hostTokenResponse(token: string): Response {
  return new Response(
    JSON.stringify({ session_grant: token, session_grant_expires_in: 3600 }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function ctx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: noopLogger,
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

interface Flags {
  readonly title: string | null;
  readonly message: string;
  readonly workspaces: readonly string[];
  readonly repos: readonly string[];
  readonly harness: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly permissionMode: string | null;
  readonly profile: string | null;
  readonly idempotencyKey: string | null;
  readonly host: string | null;
  readonly sandbox: boolean;
  readonly team: string | null;
}

const FLAGS: Flags = {
  title: null,
  message: "Summarise last night's failures",
  workspaces: [],
  repos: [],
  harness: "claude",
  model: "claude-sonnet-4-5",
  reasoningEffort: null,
  permissionMode: null,
  profile: null,
  idempotencyKey: null,
  host: null,
  sandbox: false,
  team: null,
};

function run(overrides: Partial<Flags>) {
  return buildTaskCreateCommand({ ...FLAGS, ...overrides })(ctx());
}

function unversionedLocalFingerprint(): string {
  const settings = parseUserInput(chatRunSettingsSchema, {
    ultracode: false,
    harnessId: "claude",
    model: "claude-sonnet-4-5",
    permissionMode: "full_access",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  });
  return createHash("sha256")
    .update(
      JSON.stringify([
        "",
        FLAGS.message,
        FLAGS.workspaces,
        FLAGS.repos,
        settings,
      ]),
    )
    .digest("hex");
}

async function rejection(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  );
  if (!(error instanceof CliError)) {
    throw new Error(`expected a CliError, got ${String(error)}`);
  }
  return error;
}

function epicCreateCalls() {
  return rpcMock.mock.calls.filter((call) => call[0] === "epic.create");
}

function sentRequest(index: number) {
  const call = epicCreateCalls()[index];
  if (call === undefined) {
    throw new Error(`no epic.create call at index ${index}`);
  }
  return createEpicRequestSchemaV13.parse(call[1]);
}

function answerRpc(create: () => Promise<unknown> | unknown): void {
  rpcMock.mockImplementation((method) => {
    if (method === "providers.list") {
      return Promise.resolve({ providers: [] });
    }
    return Promise.resolve().then(create);
  });
}

function failFirstCreate(cause: unknown): void {
  let creates = 0;
  answerRpc(() => {
    creates += 1;
    if (creates === 1) throw cause;
    return CREATED;
  });
}

function answerFirstCreate(value: unknown): void {
  let creates = 0;
  answerRpc(() => {
    creates += 1;
    return creates === 1 ? value : CREATED;
  });
}

/** Fails the run's `providers.list` read, which keeps the Terminal login, and sends for real. */
function delegateCreatesToRealSend(): void {
  const send = realSend.call;
  if (send === null) throw new Error("real send path not captured");
  rpcMock
    .mockRejectedValueOnce(new Error("providers.list not served"))
    .mockImplementationOnce(send);
}

async function recordFiles(): Promise<string[]> {
  return readdir(keysDir.current).catch(() => []);
}

beforeEach(async () => {
  person = nextCasePerson();
  AUTH = { ...AUTH, userId: person.userId };
  keysDir.current = await mkdtemp(join(tmpdir(), "task-create-cmd-"));
  vi.stubEnv("TRAYCER_AGENT_ID", "");
  vi.stubEnv("TRAYCER_EPIC_ID", "");
  authMock.mockResolvedValue(AUTH);
  endpointMock.mockResolvedValue(ENDPOINT);
  answerRpc(() => CREATED);
  heldTokens.table = new Map();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () =>
    hostTokenResponse(`task-host-token-${fetchMock.mock.calls.length}`),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  // A one-attempt send leaves a queued socket answer unread.
  socketRequest.mockReset();
  liveHostSocket.create = null;
  storeRotate.mockReset();
  landed.credentials = null;
  await rm(keysDir.current, { recursive: true, force: true });
});

describe("task create: the request", () => {
  it("pairs each Traycer choice with its first message charge", async () => {
    rpcMock.mockImplementation(async (method) =>
      method === "providers.list"
        ? { providers: [], traycerProfileScope: "personal-and-seats" }
        : CREATED,
    );
    for (const profile of [null, "ambient", "traycer:team:acme"]) {
      await run({ harness: "traycer", profile });
    }
    expect(
      epicCreateCalls().map((_, i) => sentRequest(i).chat?.initialMessage),
    ).toMatchObject([
      {
        settings: { profileId: "traycer:personal" },
        accountContext: { type: "PERSONAL" },
      },
      {
        settings: { profileId: "traycer:personal" },
        accountContext: { type: "PERSONAL" },
      },
      {
        settings: { profileId: "traycer:team:acme" },
        accountContext: { type: "TEAM", teamId: "acme" },
      },
    ]);
  });

  it("leaves the Traycer profile unset for an unknown owner and an older host", async () => {
    rpcMock.mockResolvedValueOnce({
      providers: [],
      traycerProfileScope: "owner-team",
    });
    for (const i of [0, 1]) {
      await run({ harness: "traycer" });
      expect(sentRequest(i).chat?.initialMessage).toMatchObject({
        settings: { profileId: null },
        accountContext: { type: "PERSONAL" },
      });
      expect(epicCreateCalls()[i][4]).toMatchObject({
        requiredHostMethodVersion: {
          method: "epic.create",
          version: { major: 1, minor: 1 },
        },
      });
    }
  });

  it("states one person-owned Task with a seeded first agent and message, on the preflighted host", async () => {
    const result = await run({
      title: "Nightly triage",
      workspaces: ["/srv/app", "/srv/lib"],
      repos: ["acme/app"],
      reasoningEffort: "high",
      profile: "profile-7",
    });

    expect(rpcMock).toHaveBeenCalledTimes(1);
    const [method, , endpoint, auth, dispatch] = rpcMock.mock.calls[0];
    expect(method).toBe("epic.create");
    expect(endpoint).toEqual(ENDPOINT);
    expect(auth).toEqual(AUTH);
    const request = sentRequest(0);
    expect(request.owner).toBeNull();
    expect(request.epic).toMatchObject({
      title: "Nightly triage",
      initialUserPrompt: "Summarise last night's failures",
      createdBy: person.userId,
    });
    expect(request.repoIdentifiers).toEqual([{ owner: "acme", repo: "app" }]);
    expect(request.workspaces).toEqual([
      { workspacePath: "/srv/app" },
      { workspacePath: "/srv/lib" },
    ]);
    const chat = request.chat;
    if (chat === null || chat === undefined) throw new Error("no chat seed");
    expect(chat).toMatchObject({
      parentId: null,
      hostId: "host-1",
      workspaceMode: "inherit",
      worktreeIntent: null,
    });
    expect(chat.initialMessage).toMatchObject({
      sender: { type: "user", userId: person.userId },
      accountContext: { type: "PERSONAL" },
      sentFromHostId: "host-1",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Summarise last night's failures" },
            ],
          },
        ],
      },
      settings: {
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        permissionMode: "full_access",
        reasoningEffort: "high",
        agentMode: "regular",
        profileId: "profile-7",
      },
    });
    // Refused before any frame by a host whose create is not the local-first
    // one, sent as one transport attempt, and keyed by the Task id it mints.
    expect(dispatch).toEqual({
      responseTimeoutMs: null,
      requiredHostMethodVersion: {
        method: "epic.create",
        version: { major: 1, minor: 1 },
      },
      signal: null,
      failFast: true,
      reauthenticate: "before-request",
      idempotencyKey: request.epic.id,
    });
    expect(result).toEqual({
      data: {
        taskId: request.epic.id,
        agentId: chat.chatId,
        alreadyCreated: false,
      },
      human: `${request.epic.id} ${chat.chatId}`,
      exitCode: 0,
    });
  });

  it("creates a folderless first agent when no folder is named, on the ambient profile", async () => {
    await run({});
    const chat = sentRequest(0).chat;
    expect(chat?.workspaceMode).toBe("folderless");
    expect(chat?.initialMessage?.settings.profileId).toBeNull();
    expect(sentRequest(0).epic.title).toBe("");
  });

  it("sends the ambient login for --profile ambient and does not move it", async () => {
    await run({ profile: "ambient" });
    expect(sentRequest(0).chat?.initialMessage?.settings.profileId).toBeNull();
    expect(rpcMock.mock.calls.map((call) => call[0])).toEqual(["epic.create"]);
  });

  it("writes no key record without --idempotency-key", async () => {
    await run({});
    expect(await recordFiles()).toEqual([]);
  });

  function serveHost(older: boolean) {
    const send = realSend.call;
    if (send === null) throw new Error("real send path not captured");
    rpcMock.mockImplementation(send);
    const latestCreate = getLatestContract(
      hostRpcRegistry["epic.create"],
      undefined,
    );
    const served = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    let negotiatedCreateVersion: SchemaVersion | null = null;
    let createdTaskId = "";
    let createdAgentId = "";
    liveHostSocket.create = (): WebSocketLike => {
      const socket: WebSocketLike = {
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        dialStarted: Promise.resolve(),
        close: () => undefined,
        send: (raw: string) => {
          const frame = clientFrameSchema.parse(JSON.parse(raw));
          if (frame.kind === "open") {
            queueMicrotask(() => {
              socket.onmessage?.({
                data: JSON.stringify({
                  kind: "openAck",
                  manifest:
                    older && "providers.list" in frame.manifest
                      ? {
                          ...frame.manifest,
                          "providers.list": { major: 10, minor: 25 },
                        }
                      : frame.manifest,
                  optionalManifest:
                    older && "providers.list" in served.optionalManifest
                      ? {
                          ...served.optionalManifest,
                          "providers.list": { major: 10, minor: 25 },
                        }
                      : served.optionalManifest,
                }),
              });
            });
            return;
          }
          if (frame.kind === "request" && frame.method === "epic.create") {
            negotiatedCreateVersion = frame.schemaVersion;
            const parsedRequest = latestCreate.requestSchema.parse(
              frame.params,
            );
            createdTaskId = parsedRequest.epic.id;
            createdAgentId = parsedRequest.chat?.chatId ?? "";
            const answer = latestCreate.responseSchema.parse({
              roomInfo: null,
              task: null,
              initialTurnStarted: true,
            });
            queueMicrotask(() => {
              socket.onmessage?.({
                data: JSON.stringify({
                  kind: "response",
                  requestId: frame.requestId,
                  method: "epic.create",
                  schemaVersion: frame.schemaVersion,
                  result: answer,
                  error: null,
                }),
              });
            });
          }
        },
      };
      queueMicrotask(() => {
        socket.onopen?.({ type: "open" });
      });
      return socket;
    };

    return {
      get negotiatedCreateVersion() {
        return negotiatedCreateVersion;
      },
      get createdTaskId() {
        return createdTaskId;
      },
      get createdAgentId() {
        return createdAgentId;
      },
      served,
    };
  }

  it("refuses a named Traycer payer before writing a create frame to an older host", async () => {
    const host = serveHost(true);
    const error = await rejection(
      run({ harness: "traycer", profile: "traycer:team:acme" }),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_INCOMPATIBLE);
    expect(host.negotiatedCreateVersion).toBeNull();
  });

  it("creates the Task and reports its ids against a host serving the latest epic.create minor", async () => {
    const host = serveHost(false);
    const stdout: string[] = [];
    const writeSpy = vi
      .spyOn(stdWrite, "writeStdout")
      .mockImplementation((text: string) => {
        stdout.push(text);
      });
    const exitCodes: number[] = [];
    try {
      await runCommandWithExit(
        buildTaskCreateCommand({ ...FLAGS, profile: "ambient" }),
        { json: false, quiet: false, noProgress: false, noBootstrap: false },
        async (code) => {
          exitCodes.push(code);
        },
      );
    } finally {
      writeSpy.mockRestore();
    }

    const { negotiatedCreateVersion, createdTaskId, createdAgentId, served } =
      host;
    expect(negotiatedCreateVersion).toEqual(
      served.optionalManifest["epic.create"],
    );
    expect(createdTaskId.length).toBeGreaterThan(0);
    expect(createdAgentId.length).toBeGreaterThan(0);
    expect(exitCodes).toEqual([0]);
    expect(stdout).toEqual([`${createdTaskId} ${createdAgentId}\n`]);
  });
});

describe("task create: refusals that create nothing", () => {
  it.each(["TRAYCER_AGENT_ID", "TRAYCER_EPIC_ID"])(
    "refuses inside an agent session (%s set) before reading the sign-in",
    async (variable) => {
      vi.stubEnv(variable, "agent-or-task-1");
      const error = await rejection(run({}));
      expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      expect(error.message).toContain("traycer_create_task");
      expect(authMock).not.toHaveBeenCalled();
      expect(rpcMock).not.toHaveBeenCalled();
    },
  );

  it("refuses --sandbox together with --host before reading the sign-in", async () => {
    const error = await rejection(run({ sandbox: true, host: "box" }));
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toContain("--sandbox");
    expect(error.message).toContain("--host");
    expect(authMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("refuses --team without --sandbox before reading the sign-in", async () => {
    const error = await rejection(run({ team: "acme" }));
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toContain("--sandbox --team");
    expect(authMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("requires --harness", async () => {
    expect((await rejection(run({ harness: null }))).code).toBe(
      CLI_ERROR_CODES.INVALID_ARGUMENT,
    );
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("refuses a relative --workspace and a --repo that is not owner/repo", async () => {
    expect((await rejection(run({ workspaces: ["srv/app"] }))).code).toBe(
      CLI_ERROR_CODES.INVALID_ARGUMENT,
    );
    for (const repo of ["acme", "acme/app/extra", "/app", "acme/"]) {
      expect((await rejection(run({ repos: [repo] }))).code).toBe(
        CLI_ERROR_CODES.INVALID_ARGUMENT,
      );
    }
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("refuses an empty message", async () => {
    expect((await rejection(run({ message: "  " }))).code).toBe(
      CLI_ERROR_CODES.INVALID_ARGUMENT,
    );
  });
});

describe("task create: a host too old for the local-first create", () => {
  it("says to update the host, and clears the key so a retry after the update creates", async () => {
    failFirstCreate(
      new HostMethodVersionUnsatisfiedError({
        requirement: { method: "epic.create", version: { major: 1, minor: 1 } },
        negotiated: { major: 1, minor: 0 },
        requestId: "req-1",
        method: "epic.create",
        hostId: "host-1",
      }),
    );
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_INCOMPATIBLE);
    expect(error.message).toContain("traycer host update");
    expect(await recordFiles()).toEqual([]);

    const result = await run({ idempotencyKey: "slot-1" });
    expect(rpcMock).toHaveBeenCalledTimes(4);
    expect(result.exitCode).toBe(0);
  });
});

describe("task create --idempotency-key", () => {
  it("returns the first run's ids with alreadyCreated for a second run of the same key", async () => {
    const first = await run({ idempotencyKey: "slot-1" });
    const second = await run({ idempotencyKey: "slot-1" });
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(second.data).toEqual({
      ...(first.data as Record<string, unknown>),
      alreadyCreated: true,
    });
    expect(second.exitCode).toBe(0);
  });

  it("replays an unversioned local keyed record from the old digest", async () => {
    const path = taskCreateKeyRecordPath(
      keysDir.current,
      person.userId,
      "legacy-1",
    );
    await writeTaskCreateKey(path, {
      state: "done",
      taskId: "task-legacy",
      agentId: "chat-legacy",
      fingerprint: unversionedLocalFingerprint(),
      writtenAt: Date.now(),
    });
    const result = await run({ idempotencyKey: "legacy-1" });
    expect(result.data).toMatchObject({
      taskId: "task-legacy",
      agentId: "chat-legacy",
      alreadyCreated: true,
    });
    expect(epicCreateCalls()).toHaveLength(0);
  });

  it("gives two concurrent runs of one key one Task: the second waits on the lock and reads done", async () => {
    let answer = (): void => undefined;
    let creates = 0;
    rpcMock.mockImplementation((method) => {
      if (method === "providers.list") {
        return Promise.resolve({ providers: [] });
      }
      creates += 1;
      if (creates === 1) {
        return new Promise((resolve) => {
          answer = () => resolve(CREATED);
        });
      }
      return Promise.resolve(CREATED);
    });
    const first = run({ idempotencyKey: "slot-1" });
    await vi.waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(2));
    const second = run({ idempotencyKey: "slot-1" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    answer();
    const [a, b] = await Promise.all([first, second]);
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(b.data).toEqual({
      ...(a.data as Record<string, unknown>),
      alreadyCreated: true,
    });
  });

  it("refuses the same key with different inputs, sending nothing", async () => {
    await run({ idempotencyKey: "slot-1" });
    const error = await rejection(
      run({ idempotencyKey: "slot-1", message: "Something else" }),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(rpcMock).toHaveBeenCalledTimes(2);
  });

  it("exits non-zero naming the ids and the record for an intent with no done, without a send", async () => {
    const path = taskCreateKeyRecordPath(
      keysDir.current,
      person.userId,
      "slot-1",
    );
    await writeTaskCreateKey(path, {
      state: "intent",
      taskId: "task-crashed",
      agentId: "chat-crashed",
      fingerprint: "unused",
      writtenAt: Date.now(),
    });
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(error.message).toContain("task-crashed");
    expect(error.message).toContain("chat-crashed");
    expect(error.message).toContain(path);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("creates past a record older than 24 hours", async () => {
    const path = taskCreateKeyRecordPath(
      keysDir.current,
      person.userId,
      "slot-1",
    );
    await writeTaskCreateKey(path, {
      state: "intent",
      taskId: "task-old",
      agentId: "chat-old",
      fingerprint: "unused",
      writtenAt: Date.now() - 25 * 60 * 60 * 1000,
    });
    const result = await run({ idempotencyKey: "slot-1" });
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(result.data).toMatchObject({ alreadyCreated: false });
  });

  it("writes no record when the host is not running, so the retry after it starts creates", async () => {
    endpointMock.mockRejectedValueOnce(
      new CliError({
        code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
        message: "traycer: host not running",
        details: null,
        exitCode: 1,
      }),
    );
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_NOT_RUNNING);
    expect(await recordFiles()).toEqual([]);
    expect((await run({ idempotencyKey: "slot-1" })).exitCode).toBe(0);
    expect(rpcMock).toHaveBeenCalledTimes(2);
  });

  it("clears the key on the typed local-store refusal, so the retry after recovery creates", async () => {
    answerFirstCreate({
      roomInfo: null,
      refusal: {
        kind: "local-store-unavailable",
        message: "Another Traycer host holds this store.",
        remedy: "Stop the other host, then try again.",
      },
    });
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(error.message).toContain("Another Traycer host holds this store.");
    expect(error.message).toContain("Stop the other host, then try again.");
    expect(await recordFiles()).toEqual([]);
    expect((await run({ idempotencyKey: "slot-1" })).exitCode).toBe(0);
    expect(rpcMock).toHaveBeenCalledTimes(4);
  });

  it("exits with the host's message on a mismatch refusal and keeps the key record, since a Task may exist under the ids", async () => {
    answerFirstCreate({
      roomInfo: null,
      refusal: {
        kind: "mismatch",
        message: "A different request already holds these ids.",
        remedy: "Check the Task before sending again.",
        destination: null,
      },
    });

    const error = await rejection(run({ idempotencyKey: "slot-1" }));

    expect(error.message).toContain(
      "A different request already holds these ids.",
    );
    expect(error.message).toContain("Check the Task before sending again.");
    const written = JSON.parse(
      await readFile(
        taskCreateKeyRecordPath(keysDir.current, person.userId, "slot-1"),
        "utf8",
      ),
    ) as { state: string; taskId: string };
    expect(written.state).toBe("intent");
    expect(written.taskId).toBe(sentRequest(0).epic.id);
  });

  function intentResponse(step: EpicCreateIntentStep) {
    return {
      roomInfo: null,
      intent: {
        intentId: "intent-1",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: "msg-1",
        revision: 1,
        step,
      },
    };
  }

  it("clears the --idempotency-key record when intent.step is task-refused, so a rerun creates", async () => {
    answerFirstCreate(
      intentResponse({
        kind: "task-refused",
        code: "denied",
        message: "You are not a member of this team.",
        remedy: "Ask an admin to add you.",
        reportable: false,
        draftRecovery: null,
      }),
    );

    const refusedError = await rejection(
      run({ idempotencyKey: "slot-refused" }),
    );
    expect(refusedError.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(refusedError.message).toContain("did not create the Task");
    expect(refusedError.message).toContain(
      "You are not a member of this team.",
    );
    expect(refusedError.message).toContain("Ask an admin to add you.");
    expect(refusedError.details).toEqual({
      step: "task-refused",
      code: "denied",
    });
    expect(await recordFiles()).toEqual([]);

    const retry = await run({ idempotencyKey: "slot-refused" });
    expect(retry.exitCode).toBe(0);
    expect(retry.data).toMatchObject({ alreadyCreated: false });
    expect(sentRequest(1).epic.id).not.toBe(sentRequest(0).epic.id);
  });

  it("clears the --idempotency-key record and never reports created when intent.step is abandoned (epoch-replaced)", async () => {
    answerFirstCreate(
      intentResponse({
        kind: "abandoned",
        reason: "epoch-replaced",
        message:
          "The Records store epoch was replaced before the task committed.",
        draftRecovery: null,
      }),
    );

    const context = ctx();
    const error = await rejection(
      buildTaskCreateCommand({
        ...FLAGS,
        idempotencyKey: "slot-abandoned",
      })(context),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.exitCode).toBe(1);
    expect(error.message).toContain("did not create the Task");
    expect(error.message).toContain(
      "The Records store epoch was replaced before the task committed.",
    );
    expect(error.message).not.toContain("was created");
    expect(error.message).not.toContain("may have been created");
    expect(error.details).toEqual({
      step: "abandoned",
      reason: "epoch-replaced",
    });
    expect(context.output.emitResult).not.toHaveBeenCalled();
    expect(context.output.humanRequired).not.toHaveBeenCalled();
    expect(await recordFiles()).toEqual([]);

    const retry = await run({ idempotencyKey: "slot-abandoned" });
    expect(retry.exitCode).toBe(0);
    expect(retry.data).toMatchObject({ alreadyCreated: false });
    expect(sentRequest(1).epic.id).not.toBe(sentRequest(0).epic.id);
  });

  it("clears the --idempotency-key record and reports not created when intent.step is abandoned (create-failed)", async () => {
    answerFirstCreate(
      intentResponse({
        kind: "abandoned",
        reason: "create-failed",
        message: "Couldn't save the conversation locally.",
        draftRecovery: null,
      }),
    );

    const error = await rejection(
      run({ idempotencyKey: "slot-abandoned-create-failed" }),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.exitCode).toBe(1);
    expect(error.message).toContain("did not create the Task");
    expect(error.message).toContain("Couldn't save the conversation locally.");
    expect(error.message).not.toContain("was created");
    expect(error.message).not.toContain("may have been created");
    expect(error.details).toEqual({
      step: "abandoned",
      reason: "create-failed",
    });
    expect(await recordFiles()).toEqual([]);

    const retry = await run({ idempotencyKey: "slot-abandoned-create-failed" });
    expect(retry.exitCode).toBe(0);
    expect(retry.data).toMatchObject({ alreadyCreated: false });
    expect(sentRequest(1).epic.id).not.toBe(sentRequest(0).epic.id);
  });

  it.each<{
    readonly label: string;
    readonly step: EpicCreateIntentStep;
    readonly expectedSubstring: string;
    readonly expectedDetails: Record<string, string>;
  }>([
    {
      label: "chat-committed with retry",
      step: {
        kind: "chat-committed",
        chatKind: "bot",
        task: { epic: null, phase: null },
        permissionState: "pending",
        retry: {
          reason: "permission-pending",
          message: "Verifying team access before sending.",
        },
      },
      expectedSubstring:
        "the Task was created, and its opening message is waiting to be sent. Verifying team access before sending.",
      expectedDetails: {
        step: "chat-committed",
        retryReason: "permission-pending",
      },
    },
    {
      label: "awaiting-sign-in after chat commit",
      step: {
        kind: "awaiting-sign-in",
        chatKind: "bot",
      },
      expectedSubstring:
        "the Task was created, and its opening message is waiting for sign-in.",
      expectedDetails: {
        step: "awaiting-sign-in",
      },
    },
    {
      label: "stopped",
      step: {
        kind: "stopped",
        chatKind: "bot",
        reason: "user-stopped",
        message: "Opening preparation was stopped.",
        draftRecovery: null,
      },
      expectedSubstring:
        "the Task was created, and its opening message was not sent. Opening preparation was stopped.",
      expectedDetails: {
        step: "stopped",
      },
    },
    {
      label: "refused",
      step: {
        kind: "refused",
        chatKind: "bot",
        code: "PERMISSION_DENIED",
        reason: "Write access was revoked.",
        draftRecovery: null,
      },
      expectedSubstring:
        "the Task was created, and its opening message was not sent. Write access was revoked.",
      expectedDetails: {
        step: "refused",
      },
    },
    {
      label: "preparation-failed",
      step: {
        kind: "preparation-failed",
        chatKind: "bot",
        code: "WORKTREE_CREATE_FAILED",
        reason: "Could not create worktree.",
        draftRecovery: null,
      },
      expectedSubstring:
        "the Task was created, and its opening message was not sent. Could not create worktree.",
      expectedDetails: {
        step: "preparation-failed",
      },
    },
  ])(
    "marks the --idempotency-key record done and reports Task was created when intent.step is $label, so a rerun replays done instead of duplicating",
    async ({ label, step, expectedSubstring, expectedDetails }) => {
      const key = `slot-created-opening-${label.replace(/\s+/g, "-")}`;
      answerFirstCreate(intentResponse(step));

      const error = await rejection(run({ idempotencyKey: key }));
      const firstReq = sentRequest(0);
      const firstChatId = firstReq.chat?.chatId ?? "";
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
      expect(error.exitCode).toBe(1);
      expect(error.message).toContain(expectedSubstring);
      expect(error.message).toContain(
        `Task ${firstReq.epic.id} (first agent ${firstChatId}) was created.`,
      );
      expect(error.message).not.toContain("may have been created");
      expect(error.details).toEqual({
        ...expectedDetails,
        taskId: firstReq.epic.id,
        agentId: firstChatId,
      });

      const written = JSON.parse(
        await readFile(
          taskCreateKeyRecordPath(keysDir.current, person.userId, key),
          "utf8",
        ),
      ) as { state: string; taskId: string; agentId: string };
      expect(written).toMatchObject({
        state: "done",
        taskId: firstReq.epic.id,
        agentId: firstChatId,
      });

      const rerun = await run({ idempotencyKey: key });
      expect(rerun.exitCode).toBe(0);
      expect(rerun.data).toEqual({
        taskId: firstReq.epic.id,
        agentId: firstChatId,
        alreadyCreated: true,
      });
      expect(epicCreateCalls()).toHaveLength(1);
    },
  );

  it("clears the implicit key record when created-opening-failed runs without --idempotency-key", async () => {
    answerFirstCreate(
      intentResponse({
        kind: "refused",
        chatKind: "bot",
        code: "PERMISSION_DENIED",
        reason: "Write access was revoked.",
        draftRecovery: null,
      }),
    );

    const error = await rejection(run({}));
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.message).toContain("was created.");
    expect(await recordFiles()).toEqual([]);
  });

  it.each<{
    readonly step: Extract<
      EpicCreateIntentStep,
      {
        readonly kind: "creating-task" | "committing-chat" | "awaiting-sign-in";
      }
    >;
    readonly expectedDetail: string;
  }>([
    {
      step: {
        kind: "creating-task",
        backend: "records",
        retry: {
          reason: "service-unavailable",
          message: "Records is temporarily unavailable.",
        },
      },
      expectedDetail: "Records is temporarily unavailable.",
    },
    {
      step: {
        kind: "committing-chat",
        backend: "records",
        task: { epic: null, phase: null },
        retry: {
          reason: "server",
          message: "Chat commit is waiting on the server.",
        },
      },
      expectedDetail: "Chat commit is waiting on the server.",
    },
    {
      step: {
        kind: "awaiting-sign-in",
        chatKind: null,
      },
      expectedDetail:
        "Sign back in with the original account and retry with the same key.",
    },
  ])(
    "retains the --idempotency-key record (state: intent) when intent.step is $step.kind",
    async ({ step, expectedDetail }) => {
      const key = `slot-${step.kind}`;
      answerFirstCreate(intentResponse(step));

      const pendingError = await rejection(run({ idempotencyKey: key }));
      expect(pendingError.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
      expect(pendingError.message).toContain(
        "the host accepted the Task request and is waiting to finish it.",
      );
      expect(pendingError.message).toContain(expectedDetail);
      expect(pendingError.message).toContain("may have been created");
      expect(pendingError.details).toEqual({ step: step.kind });

      const written = JSON.parse(
        await readFile(
          taskCreateKeyRecordPath(keysDir.current, person.userId, key),
          "utf8",
        ),
      ) as { state: string; taskId: string };
      expect(written.state).toBe("intent");
      expect(written.taskId).toBe(sentRequest(0).epic.id);

      const rerun = await rejection(run({ idempotencyKey: key }));
      expect(rerun.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
      expect(rerun.message).toContain(sentRequest(0).epic.id);
      expect(epicCreateCalls()).toHaveLength(1);
    },
  );

  it("dispatches on the preflighted host and clears the key on a failure proven to precede the frame", async () => {
    failFirstCreate(
      new RetryableTransportError({
        code: "RPC_ERROR",
        message: "dial failed",
        requestId: "req-1",
        method: "epic.create",
        fatalDetails: null,
        replaySafetyFromKey: false,
      }),
    );
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
    expect(endpointMock).toHaveBeenCalledTimes(1);
    expect(rpcMock.mock.calls[0][2]).toEqual(ENDPOINT);
    expect(await recordFiles()).toEqual([]);
  });

  it("reports a session closed before the frame left as not created, with no may-have-been-created note", async () => {
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "req-1",
      method: "epic.create",
      fatalDetails: null,
    });
    markNeverSent(error);
    failFirstCreate(error);
    const rejected = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(rejected.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
    expect(rejected.message).not.toContain("may have been created");
    expect(await recordFiles()).toEqual([]);
  });

  it.each([
    [
      "a host error after the resolver may have committed",
      new HostRpcError({
        code: "RPC_ERROR",
        message: "response failed validation",
        requestId: "req-1",
        method: "epic.create",
        fatalDetails: null,
      }),
    ],
    [
      "a lost response",
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "connection closed",
        requestId: "req-1",
        method: "epic.create",
        fatalDetails: null,
      }),
    ],
    [
      "a retry episode whose earlier attempt was sent",
      new RetryEpisodeOutcomeUnknownError(
        new HostMethodVersionUnsatisfiedError({
          requirement: {
            method: "epic.create",
            version: { major: 1, minor: 1 },
          },
          negotiated: { major: 1, minor: 0 },
          requestId: "req-2",
          method: "epic.create",
          hostId: "host-1",
        }),
      ),
    ],
  ])(
    "keeps the intent after %s, and the retry refuses",
    async (_label, cause) => {
      failFirstCreate(cause);
      await rejection(run({ idempotencyKey: "slot-1" }));
      const [file] = await recordFiles();
      const written = JSON.parse(
        await readFile(join(keysDir.current, file), "utf8"),
      ) as { state: string; taskId: string };
      expect(written.state).toBe("intent");
      expect(written.taskId).toBe(sentRequest(0).epic.id);

      const retry = await rejection(run({ idempotencyKey: "slot-1" }));
      expect(retry.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
      expect(retry.message).toContain(sentRequest(0).epic.id);
      expect(rpcMock).toHaveBeenCalledTimes(2);
    },
  );

  it("sends nothing when the intent cannot be written", async () => {
    writeKeyMock.mockRejectedValueOnce(new Error("EROFS"));
    await expect(run({ idempotencyKey: "slot-1" })).rejects.toThrow();
    expect(epicCreateCalls()).toHaveLength(0);
  });

  it("names the created Task and the record when the done record cannot be written", async () => {
    writeKeyMock
      .mockImplementationOnce(
        (
          await vi.importActual<typeof import("../../store/task-create-keys")>(
            "../../store/task-create-keys",
          )
        ).writeTaskCreateKey,
      )
      .mockRejectedValueOnce(new Error("ENOSPC"));
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    const sent = sentRequest(0);
    expect(error.message).toContain(sent.epic.id);
    expect(error.message).toContain(
      taskCreateKeyRecordPath(keysDir.current, person.userId, "slot-1"),
    );
    expect(error.details).toMatchObject({ taskId: sent.epic.id });
  });

  it("does not tell the user to delete a done record the failed write already made visible", async () => {
    const { writeTaskCreateKey: realWrite } = await vi.importActual<
      typeof import("../../store/task-create-keys")
    >("../../store/task-create-keys");
    // The atomic write renames the done record into place, then fails the
    // folder fsync, as EIO or ENOSPC can.
    writeKeyMock
      .mockImplementationOnce(realWrite)
      .mockImplementationOnce(async (path, record) => {
        await realWrite(path, record);
        throw new Error("EIO");
      });
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    const sent = sentRequest(0);
    expect(error.message).toContain(sent.epic.id);
    expect(error.message).not.toMatch(/delete/i);
    expect(error.details).toMatchObject({ taskId: sent.epic.id });

    const path = taskCreateKeyRecordPath(
      keysDir.current,
      person.userId,
      "slot-1",
    );
    const written = JSON.parse(await readFile(path, "utf8")) as {
      state: string;
    };
    expect(written.state).toBe("done");
    const rerun = await run({ idempotencyKey: "slot-1" });
    expect(rerun.data).toMatchObject({
      taskId: sent.epic.id,
      alreadyCreated: true,
    });
    expect(rpcMock).toHaveBeenCalledTimes(2);
  });

  it("clears an intent the failed write already made visible, so the rerun creates", async () => {
    const { writeTaskCreateKey: realWrite } = await vi.importActual<
      typeof import("../../store/task-create-keys")
    >("../../store/task-create-keys");
    // The atomic write renames the intent into place, then fails the folder
    // fsync: the command stops before any send.
    writeKeyMock.mockImplementationOnce(async (path, record) => {
      await realWrite(path, record);
      throw new Error("EIO");
    });
    await expect(run({ idempotencyKey: "slot-1" })).rejects.toThrow("EIO");
    expect(epicCreateCalls()).toHaveLength(0);
    expect(await recordFiles()).toEqual([]);

    const rerun = await run({ idempotencyKey: "slot-1" });
    expect(rerun.data).toMatchObject({ alreadyCreated: false });
    expect(epicCreateCalls()).toHaveLength(1);
  });

  it("does not tell the user to delete a record it cannot read back after a failed done write", async () => {
    const { writeTaskCreateKey: realWrite } = await vi.importActual<
      typeof import("../../store/task-create-keys")
    >("../../store/task-create-keys");
    writeKeyMock
      .mockImplementationOnce(realWrite)
      .mockImplementationOnce(async (path) => {
        await writeFile(path, "{torn");
        throw new Error("EIO");
      });
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(error.message).toContain(sentRequest(0).epic.id);
    expect(error.message).not.toMatch(/delete/i);
  });
});

describe("task create: a refusal answered after an earlier send", () => {
  it("stops at the missing sign-in before resolving the host or writing a record", async () => {
    authMock.mockResolvedValue(null);
    const error = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NO_CREDENTIALS);
    expect(endpointMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
    expect(await recordFiles()).toEqual([]);
  });
  it("keeps the intent when a sent attempt may have committed, so a rerun sends nothing", async () => {
    delegateCreatesToRealSend();
    // The one attempt went out under the negotiated key and its answer was
    // lost: the host may have committed the Task.
    socketRequest.mockRejectedValueOnce(
      new RetryableTransportError({
        code: "RPC_ERROR",
        message: "connection closed after the request was sent",
        requestId: "req-a",
        method: "epic.create",
        fatalDetails: null,
        replaySafetyFromKey: true,
      }),
    );

    await rejection(run({ idempotencyKey: "slot-1" }));

    const path = taskCreateKeyRecordPath(
      keysDir.current,
      person.userId,
      "slot-1",
    );
    const written = JSON.parse(await readFile(path, "utf8")) as {
      state: string;
    };
    expect(written.state).toBe("intent");
    const retry = await rejection(run({ idempotencyKey: "slot-1" }));
    expect(retry.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(socketRequest).toHaveBeenCalledTimes(1);
    // No mint by construction: only the dial asks for a host-only token, and the socket client is the test's stub that never dials.
    // The pre-work mint (a held token missing or past its end is renewed
    // before the call) is the only request authn sees: no sign-in refresh.
    expect(
      fetchMock.mock.calls.every(([url]) =>
        String(url).endsWith("/session-grant"),
      ),
    ).toBe(true);
    expect(storeRotate).not.toHaveBeenCalled();
  });

  it("refreshes sign-in after a refused fresh host-token mint, then creates", async () => {
    delegateCreatesToRealSend();
    // A usable host-only token is held, so the first dial presents it with no mint.
    heldTokens.table = new Map([
      [
        person.userId,
        new Map([
          [
            "host-1",
            {
              token: "task-host-token-held",
              expiresAtMs: Date.now() + 3_600_000,
            },
          ],
        ]),
      ],
    ]);
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(
        hostTokenResponse("task-host-token-after-refresh"),
      );
    storeRotate.mockResolvedValueOnce({
      outcome: "applied",
      credentials: {
        token: "tok-2",
        refreshToken: "tok-2-refresh",
        savedAt: "2026-01-01T00:00:00.000Z",
        user: { id: person.userId, email: "a@b.c", name: "A" },
      },
    });
    // The held host-only token is refused before the request frame. The
    // recovery's fresh mint finds the sign-in expired, so it is refreshed once
    // before minting the token used by the successful request.
    socketRequest
      .mockRejectedValueOnce(
        new HostRpcError({
          code: "UNAUTHORIZED",
          message: "bearer expired",
          requestId: "req-a",
          method: "epic.create",
          fatalDetails: {
            code: "UNAUTHORIZED",
            reason: "bearer expired",
            incompatibleMethods: null,
            upgradeGuidance: null,
            doorReason: "token_expired",
          },
        }),
      )
      .mockResolvedValueOnce(CREATED);

    const result = await run({ idempotencyKey: "slot-1" });

    expect(result.data).toMatchObject({ alreadyCreated: false });
    expect(socketRequest).toHaveBeenCalledTimes(2);
    expect(storeRotate).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const path = taskCreateKeyRecordPath(
      keysDir.current,
      person.userId,
      "slot-1",
    );
    const written = JSON.parse(await readFile(path, "utf8")) as {
      state: string;
    };
    expect(written.state).toBe("done");
  });

  it("keeps the intent when a sent attempt ends UNAUTHORIZED, without refreshing or resending", async () => {
    delegateCreatesToRealSend();
    fetchMock.mockResolvedValueOnce(hostTokenResponse("task-host-token"));
    // The session went fatal UNAUTHORIZED with the request pending, so the
    // host may have committed the Task. A second send could create a duplicate.
    const unauthorized = new HostRpcError({
      code: "UNAUTHORIZED",
      message: "session expired with the request pending",
      requestId: "req-a",
      method: "epic.create",
      fatalDetails: null,
    });
    markMayHaveReachedHost(unauthorized);
    socketRequest.mockRejectedValueOnce(unauthorized).mockResolvedValueOnce({
      roomInfo: null,
      refusal: {
        kind: "local-store-unavailable",
        message: "Another Traycer host holds this store.",
        remedy: "Stop the other host, then try again.",
      },
    });

    const error = await rejection(run({ idempotencyKey: "slot-1" }));

    const path = taskCreateKeyRecordPath(
      keysDir.current,
      person.userId,
      "slot-1",
    );
    expect(error.message).toContain(path);
    expect(socketRequest).toHaveBeenCalledTimes(1);
    // No mint by construction: only the dial asks for a host-only token, and the socket client is the test's stub that never dials.
    // The pre-work mint (a held token missing or past its end is renewed
    // before the call) is the only request authn sees: no sign-in refresh.
    expect(
      fetchMock.mock.calls.every(([url]) =>
        String(url).endsWith("/session-grant"),
      ),
    ).toBe(true);
    expect(storeRotate).not.toHaveBeenCalled();
    const written = JSON.parse(await readFile(path, "utf8")) as {
      state: string;
    };
    expect(written.state).toBe("intent");
  });
});

describe("task create: input errors name the flag, never echo the value", () => {
  it.each([
    ["--workspace", { workspaces: ["relative/private-token\n[INFO] forged"] }],
    ["--repo", { repos: ["acme/private-token/x\n[INFO] forged"] }],
  ] as const)("does not echo a raw %s value", async (flag, overrides) => {
    const error = await rejection(run(overrides));
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toContain(flag);
    expect(error.message).not.toContain("private-token");
    expect(error.message).not.toContain("\n");
  });
});

describe("task create: a signed-out Terminal login", () => {
  const signedIn = {
    providerId: "claude-code",
    auth: { status: "unauthenticated" },
    profiles: [
      {
        profileId: "ambient",
        kind: "ambient",
        enabled: true,
        auth: { status: "unauthenticated" },
      },
      {
        profileId: "profile-work",
        kind: "managed",
        enabled: true,
        auth: { status: "authenticated" },
      },
    ],
  };

  function listThenCreate(providers: readonly (typeof signedIn)[]): void {
    rpcMock.mockImplementation((method) =>
      method === "providers.list"
        ? Promise.resolve({ providers })
        : Promise.resolve(CREATED),
    );
  }

  async function storedFingerprint(key: string): Promise<string> {
    const path = taskCreateKeyRecordPath(keysDir.current, person.userId, key);
    const written = JSON.parse(await readFile(path, "utf8")) as {
      fingerprint: string;
    };
    return written.fingerprint;
  }

  it("sends the first enabled signed-in profile in the host's order when no --profile was given", async () => {
    const [ambient, work] = signedIn.profiles;
    listThenCreate([
      {
        ...signedIn,
        profiles: [
          ambient,
          { ...work, profileId: "profile-off", enabled: false },
          {
            ...work,
            profileId: "profile-out",
            auth: { status: "unauthenticated" },
          },
          work,
          { ...work, profileId: "profile-home" },
        ],
      },
    ]);
    await run({});
    expect(sentRequest(0).chat?.initialMessage?.settings.profileId).toBe(
      "profile-work",
    );
    expect(rpcMock.mock.calls.map((call) => call[0])).toEqual([
      "providers.list",
      "epic.create",
    ]);
  });

  it("leaves the Terminal login when the list cannot be read, and still creates", async () => {
    rpcMock.mockImplementation((method) => {
      if (method === "providers.list") {
        return Promise.reject(new Error("listing unread"));
      }
      return Promise.resolve(CREATED);
    });
    await run({});
    expect(sentRequest(0).chat?.initialMessage?.settings.profileId).toBeNull();
    expect(epicCreateCalls()).toHaveLength(1);
  });

  it("records the asked-for account, so a later signed-in profile does not refuse the rerun", async () => {
    let providers: readonly (typeof signedIn)[] = [];
    rpcMock.mockImplementation((method) =>
      method === "providers.list"
        ? Promise.resolve({ providers })
        : Promise.resolve(CREATED),
    );

    await run({ idempotencyKey: "slot-open" });
    expect(sentRequest(0).chat?.initialMessage?.settings.profileId).toBeNull();
    const open = await storedFingerprint("slot-open");

    providers = [signedIn];
    await run({ idempotencyKey: "slot-moved" });
    expect(sentRequest(1).chat?.initialMessage?.settings.profileId).toBe(
      "profile-work",
    );
    expect(await storedFingerprint("slot-moved")).toBe(open);

    const rerun = await run({ idempotencyKey: "slot-open" });
    expect(rerun.data).toMatchObject({ alreadyCreated: true });
    expect(epicCreateCalls()).toHaveLength(2);
  });
});
