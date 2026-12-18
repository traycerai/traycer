/**
 * `traycer task create` on a machine whose sign-in is managed (a sandbox): a
 * Task on this machine is started as the account the managed door confirms,
 * through that door and no other, with the replay record kept under that
 * account. Everything the door or the credential does not vouch for sends
 * nothing and leaves no record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  MANAGED_CLI_RPC_PATH,
  encodeManagedCliOpen,
} from "@traycer/protocol/host/managed-cli-auth";
import { LocalGrantRpcSocket } from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import { asHostAnswer } from "../../../../shared/host-transport/host-door-state";
import { HostRpcError } from "../../../../shared/host-transport/host-messenger";
import { RetryEpisodeOutcomeUnknownError } from "../../../../shared/host-transport/retrying-messenger";
import type { IWebSocketFactory } from "../../../../shared/host-transport/ws-factory";
import { buildTaskCreateCommand, type TaskCreateOptions } from "../task-create";
import { createCliWebSocketFactory } from "../../internal/cli-websocket";
import { resolveHostAuth } from "../../internal/host-auth";
import {
  callManagedHostRpcAsActor,
  FRAME_TIMEOUT_MS,
  resolveManagedEndpoint,
} from "../../internal/host-rpc";
import {
  managedUnavailable,
  readManagedActor,
  readManagedHostCredential,
} from "../../internal/managed-host-auth";
import { createCliCredentialsStore } from "../../store/credentials-store";
import { taskCreateKeyRecordPath } from "../../store/task-create-keys";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import { noopLogger } from "../../logger";

const keysDir = vi.hoisted(() => ({ current: "" }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => keysDir.current || actual.homedir() };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliTaskCreateKeysDir: () => keysDir.current };
});

vi.mock("../../internal/cli-websocket", () => ({
  createCliWebSocketFactory: vi.fn(),
}));

// The machine's sign-in is managed; the stored credential and the door's
// account are scripted. `resolveHostAuth` stays real: in managed mode it
// refuses, and a Task on this machine must never reach it.
vi.mock("../../internal/managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../internal/managed-host-auth")
  >()),
  currentCliAuthMode: () => "managed",
  isManagedCliAuth: () => true,
  isManagedSignIn: () => true,
  readManagedActor: vi.fn(),
  readManagedHostCredential: vi.fn(),
}));

vi.mock("../../internal/host-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-auth")>();
  return { ...actual, resolveHostAuth: vi.fn(actual.resolveHostAuth) };
});

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    callManagedHostRpcAsActor: vi.fn(actual.callManagedHostRpcAsActor),
    resolveManagedEndpoint: vi.fn(),
  };
});

vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return {
    ...actual,
    createCliCredentialsStore: vi.fn(() => ({
      dispose: () => undefined,
      read: async () => null,
      rotate: async () => null,
    })),
  };
});

vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return { ...actual, createCliLogger: () => actual.noopLogger };
});

const ENDPOINT = { hostId: "host-1", websocketUrl: "ws://127.0.0.1:9/rpc" };
const OWNER = "user-owner-1";
const ENVIRONMENT = "env-team-1";
const TEAM = "team-1";
const CREATED = { roomInfo: null, task: null, initialTurnStarted: false };
const ROLE_DENIAL = {
  code: "E_ROLE_FORBIDDEN",
  message: "E_ROLE_FORBIDDEN",
} as const;

const sentCreate = z.object({
  epic: z.object({ id: z.string(), createdBy: z.string() }),
  owner: z.null(),
  chat: z.object({
    hostId: z.string(),
    initialMessage: z.object({
      sender: z.object({ type: z.literal("user"), userId: z.string() }),
      accountContext: z.object({ type: z.literal("PERSONAL") }),
      sentFromHostId: z.string(),
    }),
  }),
});

type DoorAnswer =
  | { readonly result: unknown }
  | { readonly lostReply: true }
  | { readonly fatalError: string }
  | { readonly retryableFatal: string }
  | { readonly silent: true }
  | { readonly code: string; readonly message: string };

/** A managed door that serves every open and answers each request through `answer`. */
class DoorSocket extends LocalGrantRpcSocket {
  constructor(private readonly answer: (method: string) => DoorAnswer) {
    super();
    queueMicrotask(() => this.fireOpen());
  }

  override send(data: string): void {
    super.send(data);
    const frame = this.sent[this.sent.length - 1];
    if (frame === undefined) return;
    if (frame.kind === "open") {
      const { manifest, optionalManifest } = frame;
      queueMicrotask(() =>
        this.fireMessage({
          kind: "openAck",
          manifest,
          optionalManifest,
          capabilities: [],
        }),
      );
    } else if (frame.kind === "request") {
      const { requestId, method, schemaVersion } = frame;
      const given = this.answer(method);
      if ("lostReply" in given) {
        queueMicrotask(() =>
          this.onclose?.({
            code: 1006,
            reason: "connection lost",
            wasClean: false,
          }),
        );
        return;
      }
      if ("silent" in given) return;
      if ("retryableFatal" in given) {
        queueMicrotask(() =>
          this.fireMessage({
            kind: "fatalError",
            details: {
              code: given.retryableFatal,
              reason: "host is restarting",
              incompatibleMethods: null,
              upgradeGuidance: null,
              retryable: true,
            },
          }),
        );
        return;
      }
      if ("fatalError" in given) {
        queueMicrotask(() =>
          this.fireMessage({
            kind: "fatalError",
            details: {
              code: given.fatalError,
              reason: "host refused after the request",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          }),
        );
        return;
      }
      queueMicrotask(() =>
        this.fireMessage({
          kind: "response",
          requestId,
          method,
          schemaVersion,
          result: "result" in given ? given.result : null,
          error:
            "code" in given
              ? { code: given.code, message: given.message }
              : null,
        }),
      );
    }
  }
}

let door: {
  readonly sockets: DoorSocket[];
  readonly dialed: string[];
  answer: (method: string) => DoorAnswer;
};

function installDoor(): void {
  const sockets: DoorSocket[] = [];
  const dialed: string[] = [];
  door = {
    sockets,
    dialed,
    answer: (method) =>
      method === "providers.list"
        ? { result: { providers: [] } }
        : { result: CREATED },
  };
  const factory: IWebSocketFactory = {
    create: (url) => {
      dialed.push(url);
      const socket = new DoorSocket((method) => door.answer(method));
      sockets.push(socket);
      return socket;
    },
  };
  vi.mocked(createCliWebSocketFactory).mockReturnValue(factory);
}

function createRequests() {
  return door.sockets.flatMap((socket) =>
    socket.sent.flatMap((frame) =>
      frame.kind === "request" && frame.method === "epic.create"
        ? [sentCreate.parse(frame.params)]
        : [],
    ),
  );
}

function allRequestFrames(): number {
  return door.sockets.reduce(
    (count, socket) =>
      count + socket.sent.filter((frame) => frame.kind === "request").length,
    0,
  );
}

function holdCredential(
  identity: { readonly kind: "user" | "team"; readonly id: string },
  actorId: string | null,
): void {
  vi.mocked(readManagedHostCredential).mockResolvedValue({
    token: "header.payload.signature",
    expiresAtMs: Date.now() + 3_600_000,
    identity: { ...identity, label: identity.id },
    actorId,
  });
}

function holdTeamActor(): void {
  vi.mocked(readManagedActor).mockResolvedValue({
    kind: "team",
    userId: ENVIRONMENT,
  });
  holdCredential({ kind: "team", id: TEAM }, ENVIRONMENT);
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

const FLAGS: TaskCreateOptions = {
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

function run(overrides: Partial<TaskCreateOptions>) {
  return buildTaskCreateCommand({ ...FLAGS, ...overrides })(ctx());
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

async function recordFiles(): Promise<string[]> {
  return readdir(keysDir.current).catch(() => []);
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  keysDir.current = await mkdtemp(join(tmpdir(), "task-create-managed-"));
  vi.stubEnv("TRAYCER_AGENT_ID", "");
  vi.stubEnv("TRAYCER_EPIC_ID", "");
  vi.mocked(resolveManagedEndpoint).mockResolvedValue(ENDPOINT);
  vi.mocked(readManagedActor).mockResolvedValue({
    kind: "user",
    userId: OWNER,
  });
  holdCredential({ kind: "user", id: OWNER }, OWNER);
  installDoor();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await rm(keysDir.current, { recursive: true, force: true });
});

describe("traycer task create from a managed sandbox", () => {
  it("starts a personal sandbox's Task as its owner, once, through the managed door on the captured endpoint", async () => {
    const result = await run({});

    expect(result.exitCode).toBe(0);
    const [create, ...rest] = createRequests();
    expect(rest).toEqual([]);
    expect(create).toMatchObject({
      epic: { createdBy: OWNER },
      owner: null,
      chat: {
        hostId: ENDPOINT.hostId,
        initialMessage: {
          sender: { type: "user", userId: OWNER },
          accountContext: { type: "PERSONAL" },
          sentFromHostId: ENDPOINT.hostId,
        },
      },
    });
    expect(readManagedActor).toHaveBeenCalledWith(ENDPOINT, null);
    expect(new Set(door.dialed)).toEqual(
      new Set([`ws://127.0.0.1:9${MANAGED_CLI_RPC_PATH}`]),
    );
    const open = door.sockets[0]?.sent.find((frame) => frame.kind === "open");
    expect(open).toMatchObject({
      token: encodeManagedCliOpen({
        token: "header.payload.signature",
        taskCapability: null,
      }),
    });
    expect(createCliCredentialsStore).not.toHaveBeenCalled();
    expect(resolveHostAuth).not.toHaveBeenCalled();
  });

  it("starts a team sandbox's Task as its environment", async () => {
    holdTeamActor();

    const result = await run({});

    expect(result.exitCode).toBe(0);
    expect(createRequests()).toMatchObject([
      {
        epic: { createdBy: ENVIRONMENT },
        chat: { initialMessage: { sender: { userId: ENVIRONMENT } } },
      },
    ]);
    expect(resolveHostAuth).not.toHaveBeenCalled();
  });

  it("sends one create for a repeated --idempotency-key and keeps its record under the actor", async () => {
    const first = await run({ idempotencyKey: "key-1" });
    const second = await run({ idempotencyKey: "key-1" });

    expect(createRequests()).toHaveLength(1);
    expect(first.data).toMatchObject({ alreadyCreated: false });
    expect(second.data).toMatchObject({
      alreadyCreated: true,
      taskId: Reflect.get(Object(first.data), "taskId"),
      agentId: Reflect.get(Object(first.data), "agentId"),
    });
    expect(
      await exists(taskCreateKeyRecordPath(keysDir.current, OWNER, "key-1")),
    ).toBe(true);
    expect(
      await exists(
        taskCreateKeyRecordPath(keysDir.current, "user-other-1", "key-1"),
      ),
    ).toBe(false);
  });

  it("refuses a repeated key with a changed destination in managed mode and sends nothing more", async () => {
    await run({ idempotencyKey: "key-2" });
    const before = allRequestFrames();

    const refusal = await rejection(
      run({ idempotencyKey: "key-2", host: "other-computer" }),
    );

    expect(refusal.message).toBe("Sign-in is managed for this machine.");
    expect(allRequestFrames()).toBe(before);
  });

  it("sends nothing and clears the record when the credential's actor changes between the door check and the send", async () => {
    // The door confirmed OWNER; by the open the stored credential names another.
    vi.mocked(readManagedHostCredential).mockResolvedValue({
      token: "header.payload.signature",
      expiresAtMs: Date.now() + 3_600_000,
      identity: { kind: "user", id: "user-rotated-1", label: "rotated" },
      actorId: "user-rotated-1",
    });

    const refusal = await rejection(run({ idempotencyKey: "key-3" }));

    expect(refusal.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(refusal.message).not.toContain("may have been created");
    expect(allRequestFrames()).toBe(0);
    expect(createRequests()).toEqual([]);
    expect(await recordFiles()).toEqual([]);
  });

  it.each([
    ["the door does not confirm the account", managedUnavailable(false)],
    ["the door cannot be reached", managedUnavailable(true)],
  ])(
    "refuses, sends nothing and leaves no record when %s",
    async (_name, refusal) => {
      vi.mocked(readManagedActor).mockRejectedValue(refusal);

      const error = await rejection(run({ idempotencyKey: "key-4" }));

      expect(error).toBe(refusal);
      expect(allRequestFrames()).toBe(0);
      expect(door.sockets).toEqual([]);
      expect(await recordFiles()).toEqual([]);
    },
  );

  it.each([
    ["MANAGED_NOT_AVAILABLE", "a host's own wording"],
    ["VERB_NOT_ALLOWED", "Principal kind 'managed-cli' is not allowed"],
  ])(
    "reports a door's %s refusal as not created and clears the record",
    async (code, message) => {
      door.answer = (method) =>
        method === "providers.list"
          ? { result: { providers: [] } }
          : { code, message };

      const error = await rejection(run({ idempotencyKey: "key-5" }));

      expect(error.message).not.toContain("may have been created");
      expect(createRequests()).toHaveLength(1);
      expect(await recordFiles()).toEqual([]);
    },
  );

  it("lets a team viewer reuse the key once granted a write seat", async () => {
    holdTeamActor();
    const opts = { idempotencyKey: "team-role-1", profile: "ambient" };
    const granted = door.answer;
    door.answer = () => ROLE_DENIAL;

    const refusal = await rejection(run(opts));

    expect(refusal.code).toBe(CLI_ERROR_CODES.ROLE_FORBIDDEN);
    expect(refusal.message).not.toContain("may have been created");
    expect(createRequests()).toHaveLength(1);
    expect(await recordFiles()).toEqual([]);

    door.answer = granted;
    const created = await run(opts);
    const replay = await run(opts);

    expect(created.data).toMatchObject({ alreadyCreated: false });
    expect(createRequests()).toHaveLength(2);
    expect(replay.data).toMatchObject({
      alreadyCreated: true,
      taskId: createRequests()[1]?.epic.id,
    });
  });

  it.each([
    ["a personal role refusal", ROLE_DENIAL, "user"],
    [
      "a different refusal",
      { code: "FORBIDDEN", message: "not allowed" },
      "team",
    ],
    ["a lost reply", { lostReply: true }, "team"],
    [
      "a fatal frame carrying the role code",
      { fatalError: ROLE_DENIAL.code },
      "team",
    ],
  ] as const)(
    "keeps the replay intent and blocks another send after %s",
    async (_label, answer, actor) => {
      if (actor === "team") holdTeamActor();
      door.answer = () => answer;
      const opts = { idempotencyKey: "uncertain-1", profile: "ambient" };

      const failure = await rejection(run(opts));

      expect(failure.message).toContain("may have been created");
      expect(createRequests()).toHaveLength(1);
      expect(await recordFiles()).toHaveLength(1);
      const sentFrames = allRequestFrames();

      const blocked = await rejection(run(opts));
      expect(blocked.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
      expect(allRequestFrames()).toBe(sentFrames);
    },
  );

  it("keeps the intent if only a later attempt got the role refusal", async () => {
    holdTeamActor();
    const refusal = asHostAnswer(
      new HostRpcError({
        ...ROLE_DENIAL,
        requestId: "request-1",
        method: "epic.create",
        fatalDetails: null,
      }),
      ROLE_DENIAL.code,
    );
    const request = vi.mocked(callManagedHostRpcAsActor);
    request.mockRejectedValueOnce(new RetryEpisodeOutcomeUnknownError(refusal));
    const opts = { idempotencyKey: "team-retry-1", profile: "ambient" };

    const failure = await rejection(run(opts));

    expect(failure.message).toContain("may have been created");
    expect(request.mock.calls[0]?.[0]).toBe("epic.create");
    expect(await recordFiles()).toHaveLength(1);
    const blocked = await rejection(run(opts));
    expect(blocked.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reports a lost reply to an unkeyed create as an unknown outcome, not a retry", async () => {
    holdTeamActor();
    door.answer = () => ({ lostReply: true });

    const failure = await rejection(run({ profile: "ambient" }));

    expect(failure.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(failure.message).toContain(
      "the request was sent and the host may have carried it out; check before sending it again.",
    );
    expect(failure.message).toContain("may have been created");
    expect(failure.message).not.toContain("Try again");
    expect(createRequests()).toHaveLength(1);
  });

  it("keeps the record and reports an unknown outcome when the host's retryable fatal follows the send", async () => {
    holdTeamActor();
    door.answer = () => ({ retryableFatal: "HOST_RESTARTING" });
    const opts = { idempotencyKey: "retryable-fatal-1", profile: "ambient" };

    const failure = await rejection(run(opts));

    expect(failure.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(failure.message).not.toContain("Try again");
    expect(failure.message).toContain("may have been created");
    expect(createRequests()).toHaveLength(1);
    expect(await recordFiles()).toHaveLength(1);
    const sentFrames = allRequestFrames();

    const blocked = await rejection(run(opts));
    expect(blocked.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(allRequestFrames()).toBe(sentFrames);
  });

  it("keeps the record and reports a late answer when the host never answers the create", async () => {
    vi.useFakeTimers();
    try {
      door.answer = () => ({ silent: true });
      const opts = { idempotencyKey: "late-1", profile: "ambient" };

      const pending = rejection(run(opts));
      await vi.waitFor(() => expect(createRequests()).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(FRAME_TIMEOUT_MS + 1);
      const failure = await pending;

      expect(failure.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
      expect(
        failure.message.startsWith(
          "The host is taking longer than expected to answer. The request was sent and may still be carried out; check before sending it again.",
        ),
      ).toBe(true);
      expect(failure.message).toContain("may have been created");
      expect(createRequests()).toHaveLength(1);
      expect(await recordFiles()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses inside an agent session before reading any sign-in or the door", async () => {
    vi.stubEnv("TRAYCER_AGENT_ID", "agent-1");

    await rejection(run({}));

    expect(readManagedActor).not.toHaveBeenCalled();
    expect(readManagedHostCredential).not.toHaveBeenCalled();
    expect(resolveManagedEndpoint).not.toHaveBeenCalled();
    expect(door.sockets).toEqual([]);
  });
});
