/**
 * `traycer task create --host` / `--sandbox`: exact id, ambiguous name, no
 * silent fallback, team billing, named-sandbox result, unkeyed distinct
 * creates, keyed replay, create-key retry, and terminal-key rotation.
 * Placement and sandbox cloud calls are faked; no live IAP or control plane.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEpicRequestSchemaV13 } from "@traycer/protocol/host/epic/unary-schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION } from "@traycer/protocol/host/registry";
import { AUTHENTICATED_USER_FIXTURE_ID } from "../../../../shared/test-fixtures/authenticated-user";
import { buildTaskCreateCommand } from "../task-create";
import { resolveHostAuth } from "../../internal/host-auth";
import {
  callHostRpcAtResolvedEndpoint,
  resolveEndpoint,
} from "../../internal/host-rpc";
import {
  localTaskPlacement,
  openTaskPlacement,
  readTaskCloud,
  readTaskHosts,
  type TaskPlacement,
} from "../../internal/task-placement";
import {
  createTaskSandbox,
  planTaskSandbox,
  readyTaskSandbox,
  TaskSandboxCreatedRefusal,
  TaskSandboxNeedsFreshKeyError,
} from "../../internal/task-sandbox";
import {
  HostMethodVersionUnsatisfiedError,
  HostTransportFailureError,
  RetryableTransportError,
} from "../../../../shared/host-transport/host-messenger";
import { CLI_ERROR_CODES, CliError, cliError } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import { noopLogger } from "../../logger";
import {
  readTaskCreateKey,
  TASK_CREATE_KEY_TTL_MS,
  taskCreateKeyRecordPath,
  writeTaskCreateKey,
  type TaskSandboxPlan,
} from "../../store/task-create-keys";
import {
  taskHost,
  taskDirectory,
  SANDBOX_SELECTION,
  TASK_CLOUD_EMAIL,
  taskCloud,
} from "../../internal/__tests__/task-cloud-test-support";

const keysDir = vi.hoisted(() => ({ current: "" }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => keysDir.current || actual.homedir(), // home-use homedir read fallback before the mock home is set
  };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliTaskCreateKeysDir: () => keysDir.current };
});

vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: vi.fn() }));

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    resolveEndpoint: vi.fn(),
    callHostRpcAtResolvedEndpoint: vi.fn(),
  };
});

vi.mock("../../internal/task-placement", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/task-placement")>();
  return {
    ...actual,
    readTaskCloud: vi.fn(),
    readTaskHosts: vi.fn(),
    openTaskPlacement: vi.fn(),
  };
});

vi.mock("../../internal/iap-proxy-token", () => ({
  cliIapProxyToken: async () => null,
}));

vi.mock("../../internal/task-sandbox", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/task-sandbox")>();
  return {
    ...actual,
    planTaskSandbox: vi.fn(),
    createTaskSandbox: vi.fn(),
    readyTaskSandbox: vi.fn(),
  };
});

const authMock = vi.mocked(resolveHostAuth);
const endpointMock = vi.mocked(resolveEndpoint);
const rpcMock = vi.mocked(callHostRpcAtResolvedEndpoint);
const cloudMock = vi.mocked(readTaskCloud);
const hostsMock = vi.mocked(readTaskHosts);
const openMock = vi.mocked(openTaskPlacement);
const planMock = vi.mocked(planTaskSandbox);
const createSandboxMock = vi.mocked(createTaskSandbox);
const readyMock = vi.mocked(readyTaskSandbox);

const AUTH = {
  token: "tok",
  authnBaseUrl: "https://authn.test",
  userId: AUTHENTICATED_USER_FIXTURE_ID,
};

const CREATED = { roomInfo: null, task: null, initialTurnStarted: false };

const PLAN: TaskSandboxPlan = {
  name: "sandbox-plan",
  quote: "Linux, 2 vCPU, 4 GB memory, 20 GB disk · 0.08 credits/hour",
  environmentId: null,
  teamId: null,
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20480,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: 10_080,
  },
};

const TEAM_PLAN: TaskSandboxPlan = {
  ...PLAN,
  teamId: "team-acme",
  environmentId: "env-acme",
};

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
  harness: SANDBOX_SELECTION.harnessId,
  model: SANDBOX_SELECTION.model,
  reasoningEffort: null,
  permissionMode: null,
  profile: null,
  idempotencyKey: null,
  host: null,
  sandbox: false,
  team: null,
};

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

function run(overrides: Partial<Flags>) {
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

function placementFor(fields: {
  readonly hostId: string;
  readonly teamId: string | null;
  readonly createdBy: string;
}): TaskPlacement {
  return localTaskPlacement(
    { hostId: fields.hostId, websocketUrl: "ws://127.0.0.1:9/rpc" },
    AUTH,
    fields.teamId,
    fields.createdBy,
  );
}

function epicCreateCalls() {
  return rpcMock.mock.calls.filter((entry) => entry[0] === "epic.create");
}

function defaultModelCalls() {
  return rpcMock.mock.calls.filter(
    (entry) => entry[0] === "agent.listHarnessModels",
  );
}

function sentCreate(index: number) {
  const call = epicCreateCalls()[index];
  if (call === undefined) {
    throw new Error(`no epic.create call at index ${index}`);
  }
  return createEpicRequestSchemaV13.parse(call[1]);
}

function failEpicCreate(): void {
  rpcMock.mockImplementation((method) => {
    if (method === "providers.list") {
      return Promise.resolve({ providers: [] });
    }
    return Promise.reject(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "connection closed",
        requestId: "req-1",
        method: "epic.create",
        fatalDetails: null,
      }),
    );
  });
}

function restoreEpicCreate(): void {
  rpcMock.mockImplementation((method) => {
    if (method === "providers.list") {
      return Promise.resolve({ providers: [] });
    }
    return Promise.resolve(CREATED);
  });
}

function acceptedSandbox(): SandboxSummary {
  return {
    id: "sbx_1",
    hostId: "host-sbx-1",
    kind: "agent",
    provider: "firecracker",
    region: "us-east",
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20480,
    displayName: "build-box",
    state: "awake",
    frozen: false,
    updating: false,
    failureCode: null,
    idleMinutes: null,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 1_791_000_000_000,
    lastTransitionAt: 1_791_000_010_000,
    lastActivityAt: null,
    destroyedAt: null,
    frozenAt: null,
    guestConfigured: null,
    guestConfigFailureReason: null,
    phase: null,
    routes: null,
    priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
    environmentId: null,
    createdBy: null,
    wakePayer: null,
    keptBy: null,
    restingSince: null,
    destroyAfterRestingMinutes: null,
    destroyAt: null,
    createdByTaskId: null,
    createdByAgentName: null,
    createdByTaskTitle: null,
    keptAt: null,
    operation: null,
    regionLabel: null,
    withdrawalEndsAt: null,
  };
}

beforeEach(async () => {
  keysDir.current = await mkdtemp(join(tmpdir(), "task-create-placement-"));
  authMock.mockResolvedValue(AUTH);
  cloudMock.mockResolvedValue(taskCloud(TASK_CLOUD_EMAIL));
  endpointMock.mockRejectedValue(new Error("local endpoint unused"));
  restoreEpicCreate();
  planMock.mockResolvedValue(PLAN);
  createSandboxMock.mockResolvedValue(acceptedSandbox());
  readyMock.mockResolvedValue(
    taskHost("host-sbx-1", "sandbox-plan", {
      kind: "sandbox",
      sandboxState: "awake",
    }),
  );
});

afterEach(async () => {
  vi.clearAllMocks();
  await rm(keysDir.current, { recursive: true, force: true });
});

describe("task create --host", () => {
  it("holds Personal for an unknown payer scope while allowing omission and older computers", async () => {
    hostsMock.mockResolvedValue(taskDirectory([taskHost("host-a", "box", {})]));
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-a",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    const flags = { host: "box", harness: "traycer" };
    const error = await rejection(run({ ...flags, profile: "ambient" }));
    expect(error.message).toBe(
      "traycer: that computer can't tell yet who can pay for Traycer on it. Try again in a moment.",
    );
    expect(epicCreateCalls()).toHaveLength(0);
    await run(flags);
    rpcMock.mockImplementation(async (method) => {
      if (method === "providers.list")
        throw new HostMethodVersionUnsatisfiedError({
          requirement: {
            method: "providers.list",
            version: { major: 10, minor: 26 },
          },
          negotiated: { major: 10, minor: 25 },
          requestId: "r",
          method,
          hostId: "host-a",
        });
      return CREATED;
    });
    await run({ ...flags, profile: "ambient" });
    for (const index of [0, 1])
      expect(sentCreate(index).chat?.initialMessage).toMatchObject({
        settings: { profileId: null },
        accountContext: { type: "PERSONAL" },
      });
  });
  it("uses the named host's default model before creating the Task", async () => {
    const chosen = taskHost("host-a", "box", {});
    hostsMock.mockResolvedValue(taskDirectory([chosen]));
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-a",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.listHarnessModels") {
        return {
          harnessId: SANDBOX_SELECTION.harnessId,
          profileId: null,
          models: [],
          defaultModel: "codex-host-default",
        };
      }
      if (method === "providers.list") return { providers: [] };
      return CREATED;
    });

    const result = await run({ host: "box", model: null });

    const lookup = defaultModelCalls()[0];
    const create = epicCreateCalls()[0];
    if (lookup === undefined || create === undefined) {
      throw new Error("expected model lookup and Task create");
    }
    expect(lookup[1]).toMatchObject({
      defaultModelFor: { workingDirectory: null },
    });
    expect(defaultModelCalls()).toHaveLength(1);
    expect(lookup[2]).toMatchObject({ hostId: "host-a" });
    const lookupIndex = rpcMock.mock.calls.indexOf(lookup);
    const createIndex = rpcMock.mock.calls.indexOf(create);
    expect(rpcMock.mock.invocationCallOrder[lookupIndex]).toBeLessThan(
      rpcMock.mock.invocationCallOrder[createIndex],
    );
    expect(sentCreate(0).chat?.initialMessage?.settings.model).toBe(
      "codex-host-default",
    );
    expect(result.data).toMatchObject({ model: "codex-host-default" });
    expect(result.human).toContain("\nUsing model codex-host-default.");
  });

  it("places on the exact host id when another row shares the name", async () => {
    const chosen = taskHost("host-a", "box", {});
    const twin = taskHost("host-b", "box", {});
    hostsMock.mockResolvedValue(taskDirectory([chosen, twin]));
    const placement = placementFor({
      hostId: "host-a",
      teamId: null,
      createdBy: TASK_CLOUD_EMAIL,
    });
    openMock.mockResolvedValue(placement);

    const result = await run({ host: "host-a" });
    expect(openMock).toHaveBeenCalledWith(expect.anything(), chosen);
    expect(endpointMock).not.toHaveBeenCalled();
    const created = sentCreate(0);
    expect(created.epic).toMatchObject({
      createdBy: TASK_CLOUD_EMAIL,
      initialUserPrompt: "Summarise last night's failures",
    });
    expect(created.chat).toMatchObject({
      hostId: "host-a",
      initialMessage: {
        sender: { type: "user", userId: AUTHENTICATED_USER_FIXTURE_ID },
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
      },
    });
    expect(result.data).toMatchObject({
      alreadyCreated: false,
    });
    expect(result.data).not.toHaveProperty("sandboxName");
  });

  it("refuses an ambiguous name and lists the matching ids", async () => {
    hostsMock.mockResolvedValue(
      taskDirectory([
        taskHost("host-a", "box", {}),
        taskHost("host-b", "box", {}),
      ]),
    );
    const error = await rejection(run({ host: "box" }));
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toContain('"host-a"');
    expect(error.message).toContain('"host-b"');
    expect(openMock).not.toHaveBeenCalled();
    expect(endpointMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown name instead of falling back to this computer", async () => {
    hostsMock.mockResolvedValue(taskDirectory([taskHost("host-a", "box", {})]));
    const error = await rejection(run({ host: "missing" }));
    expect(error.code).toBe(CLI_ERROR_CODES.NOT_FOUND);
    expect(openMock).not.toHaveBeenCalled();
    expect(endpointMock).not.toHaveBeenCalled();
  });

  it("includes sandboxName when the named computer is a sandbox with a display name", async () => {
    const named = taskHost("host-sbx-1", "build-box", {
      kind: "sandbox",
      sandboxState: "awake",
    });
    hostsMock.mockResolvedValue(taskDirectory([named]));
    const ready = taskHost("host-sbx-1", "build-box", {
      kind: "sandbox",
      sandboxState: "awake",
    });
    readyMock.mockResolvedValue(ready);
    const placement = placementFor({
      hostId: "host-sbx-1",
      teamId: null,
      createdBy: TASK_CLOUD_EMAIL,
    });
    openMock.mockResolvedValue(placement);

    const result = await run({ host: "build-box" });
    expect(readyMock).toHaveBeenCalledWith(
      expect.anything(),
      named,
      null,
      expect.objectContaining(SANDBOX_SELECTION),
    );
    expect(openMock).toHaveBeenCalledWith(expect.anything(), ready);
    expect(result.data).toMatchObject({
      alreadyCreated: false,
      sandboxName: "build-box",
    });
    expect(result.human).toContain("build-box");
  });

  it("replays a named keyed result offline with the same selector", async () => {
    const named = taskHost("host-sbx-1", "build-box", {
      kind: "sandbox",
      sandboxState: "awake",
    });
    hostsMock.mockResolvedValue(taskDirectory([named]));
    readyMock.mockResolvedValue(named);
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    await run({ host: "build-box", idempotencyKey: "named-1" });
    const created = sentCreate(0);
    hostsMock.mockRejectedValue(new Error("directory offline"));
    cloudMock.mockRejectedValue(new Error("directory offline"));
    openMock.mockRejectedValue(new Error("placement unused"));
    const second = await run({
      host: "build-box",
      idempotencyKey: "named-1",
    });
    expect(openMock).toHaveBeenCalledTimes(1);
    expect(second.data).toMatchObject({
      taskId: created.epic.id,
      alreadyCreated: true,
      sandboxName: "build-box",
    });
  });

  it("refuses a named keyed replay aimed at a different destination", async () => {
    const named = taskHost("host-sbx-1", "build-box", {
      kind: "sandbox",
      sandboxState: "awake",
    });
    hostsMock.mockResolvedValue(taskDirectory([named]));
    readyMock.mockResolvedValue(named);
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    await run({ host: "build-box", idempotencyKey: "named-2" });
    const error = await rejection(
      run({ host: "other-box", idempotencyKey: "named-2" }),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toContain("different destination");
    expect(sentCreate(0).epic.id).toBeDefined();
    expect(
      rpcMock.mock.calls.filter((entry) => entry[0] === "epic.create"),
    ).toHaveLength(1);
  });
});

describe("task create local default model", () => {
  it("uses the first workspace when asking the local host for its default", async () => {
    endpointMock.mockResolvedValue({
      hostId: "host-local",
      websocketUrl: "ws://127.0.0.1:9/rpc",
    });
    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.listHarnessModels") {
        return {
          harnessId: SANDBOX_SELECTION.harnessId,
          profileId: null,
          models: [],
          defaultModel: "codex-workspace-default",
        };
      }
      if (method === "providers.list") return { providers: [] };
      return CREATED;
    });

    const result = await run({
      model: null,
      workspaces: ["/srv/first", "/srv/second"],
    });

    expect(defaultModelCalls()[0]?.[1]).toMatchObject({
      defaultModelFor: { workingDirectory: "/srv/first" },
    });
    expect(sentCreate(0).chat?.initialMessage?.settings.model).toBe(
      "codex-workspace-default",
    );
    expect(result.data).toMatchObject({ model: "codex-workspace-default" });
    expect(result.human).toContain("\nUsing model codex-workspace-default.");
  });

  it("skips model discovery when --model is explicit", async () => {
    endpointMock.mockResolvedValue({
      hostId: "host-local",
      websocketUrl: "ws://127.0.0.1:9/rpc",
    });

    const result = await run({ model: "codex-explicit" });
    const { epic, chat } = sentCreate(0);

    expect(defaultModelCalls()).toHaveLength(0);
    expect(chat?.initialMessage?.settings.model).toBe("codex-explicit");
    expect(result.data).not.toHaveProperty("model");
    expect(result.human).toBe(`${epic.id} ${chat?.chatId}`);
  });

  it("replays a keyed default model without looking it up again", async () => {
    endpointMock.mockResolvedValue({
      hostId: "host-local",
      websocketUrl: "ws://127.0.0.1:9/rpc",
    });
    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.listHarnessModels") {
        return {
          harnessId: SANDBOX_SELECTION.harnessId,
          profileId: null,
          models: [],
          defaultModel: "codex-replay-default",
        };
      }
      if (method === "providers.list") return { providers: [] };
      return CREATED;
    });

    const first = await run({ model: null, idempotencyKey: "default-1" });
    const firstCreate = sentCreate(0);
    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "default-1",
    );
    const record = await readTaskCreateKey(recordPath, Date.now());
    expect(record.kind).toBe("done");
    if (record.kind !== "done")
      throw new Error("expected completed Task record");
    expect(record.record.defaultModel).toBe("codex-replay-default");

    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.listHarnessModels") {
        throw new Error("a completed replay must not look up a model");
      }
      if (method === "providers.list") return { providers: [] };
      return CREATED;
    });
    const second = await run({ model: null, idempotencyKey: "default-1" });

    expect(defaultModelCalls()).toHaveLength(1);
    expect(epicCreateCalls()).toHaveLength(1);
    expect(first.data).toMatchObject({ model: "codex-replay-default" });
    expect(second.data).toMatchObject({
      taskId: firstCreate.epic.id,
      alreadyCreated: true,
      model: "codex-replay-default",
    });
    expect(second.human).toContain("\nUsing model codex-replay-default.");
  });
});

describe("task create keyed local replay", () => {
  it("returns the original endpoint error on a legacy keyed replay when the local host is gone", async () => {
    endpointMock.mockResolvedValue({
      hostId: "host-1",
      websocketUrl: "ws://127.0.0.1:9/rpc",
    });
    await run({
      host: null,
      sandbox: false,
      idempotencyKey: "local-1",
    });
    expect(
      rpcMock.mock.calls.filter((entry) => entry[0] === "epic.create"),
    ).toHaveLength(1);
    const stopped = new CliError({
      code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
      message: "traycer: host not running",
      details: null,
      exitCode: 1,
    });
    endpointMock.mockRejectedValue(stopped);
    const error = await rejection(
      run({
        host: null,
        sandbox: false,
        idempotencyKey: "local-1",
      }),
    );
    expect(error).toBe(stopped);
    expect(
      rpcMock.mock.calls.filter((entry) => entry[0] === "epic.create"),
    ).toHaveLength(1);
  });
});

describe("task create --sandbox", () => {
  it("keeps an implicit sandbox purchase when its default-model lookup needs an upgraded host", async () => {
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.listHarnessModels") {
        throw new HostMethodVersionUnsatisfiedError({
          requirement: AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
          negotiated: { major: 2, minor: 2 },
          requestId: "req-model-catalog",
          method: "agent.listHarnessModels",
          hostId: "host-sbx-1",
        });
      }
      if (method === "providers.list") return { providers: [] };
      return CREATED;
    });

    const error = await rejection(run({ sandbox: true, model: null }));

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_INCOMPATIBLE);
    expect(error.message).toContain("traycer host update");
    expect.soft(error.message).toMatch(/no Task was sent/i);
    expect.soft(error.message).toContain("sandbox-plan");
    expect.soft(error.message).toContain("`--host host-sbx-1`");
    expect.soft(error.message).toMatch(/omit[^.]*`--team`/i);
    expect.soft(error.message).toMatch(/same command|same sandbox/i);
    expect(epicCreateCalls()).toHaveLength(0);
    expect(planMock).toHaveBeenCalledTimes(1);
    expect(createSandboxMock).toHaveBeenCalledTimes(1);

    const files = (await readdir(keysDir.current)).filter((name) =>
      name.endsWith(".json"),
    );
    expect(files).toHaveLength(1);
    const record = await readTaskCreateKey(
      join(keysDir.current, files[0]),
      Date.now(),
    );
    if (record.kind !== "sandbox") {
      throw new Error("expected the implicit sandbox purchase record");
    }
    expect(record.record.hostId).toBe("host-sbx-1");
    expect(record.record.plan).toEqual(PLAN);

    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.listHarnessModels") {
        return {
          harnessId: SANDBOX_SELECTION.harnessId,
          profileId: null,
          models: [],
          defaultModel: "codex-recovered-default",
        };
      }
      if (method === "providers.list") return { providers: [] };
      return CREATED;
    });

    const result = await run({ sandbox: true, model: null });

    expect(planMock).toHaveBeenCalledTimes(1);
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    expect(readyMock).toHaveBeenCalledTimes(2);
    expect(readyMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "host-sbx-1",
      null,
      expect.objectContaining({
        harnessId: SANDBOX_SELECTION.harnessId,
        model: null,
      }),
    );
    expect(defaultModelCalls()).toHaveLength(2);
    expect(epicCreateCalls()).toHaveLength(1);
    expect(sentCreate(0).chat?.initialMessage?.settings.model).toBe(
      "codex-recovered-default",
    );
    expect(result.data).toMatchObject({
      model: "codex-recovered-default",
      sandboxName: PLAN.name,
    });
  });

  it("prices and readies a new sandbox before looking up its default model", async () => {
    const placement = placementFor({
      hostId: "host-sbx-1",
      teamId: null,
      createdBy: TASK_CLOUD_EMAIL,
    });
    openMock.mockResolvedValue(placement);
    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.listHarnessModels") {
        return {
          harnessId: SANDBOX_SELECTION.harnessId,
          profileId: null,
          models: [],
          defaultModel: "codex-sandbox-default",
        };
      }
      if (method === "providers.list") return { providers: [] };
      return CREATED;
    });

    const result = await run({ sandbox: true, model: null });

    const lookup = defaultModelCalls()[0];
    const create = epicCreateCalls()[0];
    if (lookup === undefined || create === undefined) {
      throw new Error("expected model lookup and Task create");
    }
    expect(planMock.mock.invocationCallOrder[0]).toBeLessThan(
      createSandboxMock.mock.invocationCallOrder[0],
    );
    expect(createSandboxMock.mock.invocationCallOrder[0]).toBeLessThan(
      readyMock.mock.invocationCallOrder[0],
    );
    const lookupIndex = rpcMock.mock.calls.indexOf(lookup);
    const createIndex = rpcMock.mock.calls.indexOf(create);
    expect(readyMock.mock.invocationCallOrder[0]).toBeLessThan(
      rpcMock.mock.invocationCallOrder[lookupIndex],
    );
    expect(rpcMock.mock.invocationCallOrder[lookupIndex]).toBeLessThan(
      rpcMock.mock.invocationCallOrder[createIndex],
    );
    expect(lookup[1]).toMatchObject({
      defaultModelFor: { workingDirectory: null },
    });
    expect(sentCreate(0).chat?.initialMessage?.settings.model).toBe(
      "codex-sandbox-default",
    );
    expect(result.data).toMatchObject({ model: "codex-sandbox-default" });
    expect(result.human).toContain("\nUsing model codex-sandbox-default.");
  });

  it("does not probe a default when the person supplied --model", async () => {
    const placement = placementFor({
      hostId: "host-sbx-1",
      teamId: null,
      createdBy: TASK_CLOUD_EMAIL,
    });
    openMock.mockResolvedValue(placement);

    const result = await run({ sandbox: true, model: "codex-explicit" });
    const { epic, chat } = sentCreate(0);

    expect(defaultModelCalls()).toHaveLength(0);
    expect(chat?.initialMessage?.settings.model).toBe("codex-explicit");
    expect(result.data).not.toHaveProperty("model");
    expect(result.human).toBe(`${epic.id} ${chat?.chatId} sandbox-plan`);
  });

  function openTeamSandbox() {
    planMock.mockResolvedValue(TEAM_PLAN);
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: "team-acme",
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
  }

  describe("the sandbox purchase on the wire", () => {
    const flags = { sandbox: true, harness: "traycer" };
    const account = { type: "TEAM", teamId: "team-acme" };
    const profile = "traycer:team:team-acme";

    async function purchases() {
      const actual = await vi.importActual<
        typeof import("../../internal/task-sandbox")
      >("../../internal/task-sandbox");
      createSandboxMock.mockImplementation(actual.createTaskSandbox);
      openMock.mockResolvedValue(
        placementFor({
          hostId: "host-sbx-1",
          teamId: null,
          createdBy: TASK_CLOUD_EMAIL,
        }),
      );
      rpcMock.mockImplementation(async (method) =>
        method === "providers.list"
          ? { providers: [], traycerProfileScope: "personal-and-seats" }
          : CREATED,
      );
      const posted: unknown[] = [];
      const reply = vi.fn(async () => {
        const sandbox = acceptedSandbox();
        return Response.json({
          sandboxId: sandbox.id,
          hostId: sandbox.hostId,
          sandbox,
        });
      });
      vi.stubGlobal(
        "fetch",
        (input: RequestInfo | URL, init: RequestInit | undefined) => {
          if (
            new URL(String(input)).pathname !== "/api/sandboxes" ||
            init?.method !== "POST" ||
            typeof init.body !== "string"
          )
            throw new Error("unexpected sandbox request");
          posted.push(JSON.parse(init.body));
          return reply();
        },
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      return { posted, reply };
    }

    it.each([
      { profileId: profile, payer: account },
      { profileId: "traycer:personal", payer: { type: "PERSONAL" } },
    ])(
      "charges a private sandbox and first message to $profileId",
      async ({ profileId, payer }) => {
        const { posted } = await purchases();
        await run({ ...flags, profile: profileId });
        expect(posted).toMatchObject([
          { environmentId: null, accountContext: payer },
        ]);
        expect(sentCreate(0).chat?.initialMessage).toMatchObject({
          settings: { profileId },
          accountContext: payer,
        });
      },
    );

    it.each(["ambient", "traycer:personal", "traycer:team:other"])(
      "refuses %s before buying or recording a team sandbox",
      async (profile) => {
        const { posted } = await purchases();
        openTeamSandbox();
        const idempotencyKey = "team-conflict";
        const error = await rejection(
          run({ ...flags, team: "acme", profile, idempotencyKey }),
        );
        expect(error.message).toBe(
          "traycer: task create: the team pays for Traycer on its own sandbox. Omit --profile, or omit --team to have another account pay.",
        );
        expect(posted).toEqual([]);
        expect(epicCreateCalls()).toEqual([]);
        expect(
          (
            await readTaskCreateKey(
              taskCreateKeyRecordPath(
                keysDir.current,
                AUTH.userId,
                idempotencyKey,
              ),
              Date.now(),
            )
          ).kind,
        ).toBe("absent");
      },
    );

    it("buys the team's sandbox with a named Codex profile", async () => {
      const { posted } = await purchases();
      openTeamSandbox();
      await run({
        sandbox: true,
        team: "acme",
        harness: "codex",
        profile: "company",
      });
      expect(posted).toMatchObject([{ environmentId: "env-acme" }]);
      expect(posted[0]).not.toHaveProperty("accountContext");
      expect(sentCreate(0)).toMatchObject({
        owner: { kind: "team", teamId: "team-acme" },
        chat: {
          initialMessage: {
            settings: { harnessId: "codex", profileId: "company" },
          },
        },
      });
    });

    it.each([null, profile])(
      "buys a team sandbox with its owner paying for %s",
      async (profile) => {
        const { posted } = await purchases();
        openTeamSandbox();
        rpcMock.mockImplementation(async (method) =>
          method === "providers.list"
            ? { providers: [], traycerProfileScope: "owner-team" }
            : CREATED,
        );
        await run({ ...flags, team: "acme", profile });
        expect(posted).toMatchObject([{ environmentId: "env-acme" }]);
        expect(posted[0]).not.toHaveProperty("accountContext");
        expect(sentCreate(0).chat?.initialMessage).toMatchObject({
          settings: { profileId: "traycer:team:team-acme" },
          accountContext: account,
        });
      },
    );

    it.each([
      { harness: "traycer", profile: null },
      { harness: "traycer", profile: "ambient" },
      { harness: "codex", profile: "company" },
    ])(
      "omits the sandbox payer for $harness with profile $profile",
      async (choice) => {
        const { posted } = await purchases();
        await run({ sandbox: true, ...choice });
        expect(posted).toMatchObject([{ environmentId: null }]);
        expect(posted[0]).not.toHaveProperty("accountContext");
      },
    );

    it.each(["legacy", "another team", "saved", "omitted", "codex", "receipt"])(
      "checks the sandbox plan after a lost create reply (%s)",
      async (scenario) => {
        const { posted, reply } = await purchases();
        reply.mockRejectedValueOnce(new Error("connection lost"));
        const idempotencyKey = "sandbox-payer";
        const options = {
          ...flags,
          idempotencyKey,
          harness: scenario === "codex" ? "codex" : "traycer",
          profile:
            scenario === "omitted"
              ? null
              : scenario === "codex"
                ? "company"
                : profile,
        };
        expect((await rejection(run(options))).code).toBe(
          CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
        );
        const path = taskCreateKeyRecordPath(
          keysDir.current,
          AUTH.userId,
          idempotencyKey,
        );
        const saved = await readTaskCreateKey(path, Date.now());
        if (saved.kind !== "sandbox") throw new Error("missing purchase");
        const { record } = saved;
        expect(record.hostId).toBeNull();
        const initial = posted.shift();
        if (
          scenario === "legacy" ||
          scenario === "another team" ||
          scenario === "receipt"
        ) {
          // The earlier command fingerprint covers the same flags, but its plan predates payer selection.
          const plan =
            scenario === "another team"
              ? {
                  ...TEAM_PLAN,
                  teamId: "team-birch",
                  environmentId: "env-birch",
                }
              : PLAN;
          await writeTaskCreateKey(path, {
            ...record,
            plan,
            hostId: scenario === "receipt" ? "host-sbx-1" : null,
          });
        }
        if (scenario === "legacy" || scenario === "another team") {
          const bytes = await readFile(path);
          const error = await rejection(run(options));
          expect(error.message).toContain(
            "asked another account to pay for sandbox-plan. This run bought nothing. Check your sandbox list.",
          );
          expect(error.message).toContain("replace `--sandbox` with `--host`");
          expect(error.message).toContain(
            "If it was never created, delete " +
              path +
              " to start a new attempt.",
          );
          expect(error.message).not.toMatch(/team-acme|team-birch/);
          expect(posted).toEqual([]);
          expect(epicCreateCalls()).toEqual([]);
          expect(await readFile(path)).toEqual(bytes);
          return;
        }
        await run(options);
        if (scenario === "receipt") {
          expect(posted).toEqual([]);
          expect(readyMock).toHaveBeenCalledWith(
            expect.anything(),
            "host-sbx-1",
            null,
            expect.anything(),
          );
        } else {
          expect(posted).toEqual([initial]);
          expect(posted).toMatchObject([
            { clientRequestId: record.taskId, environmentId: null },
          ]);
          if (scenario === "saved")
            expect(posted[0]).toMatchObject({ accountContext: account });
        }
        expect(sentCreate(0).epic.id).toBe(record.taskId);
      },
    );
  });

  it("refuses ambient before purchase and tolerates an unreachable team sandbox with no profile", async () => {
    openTeamSandbox();
    rpcMock.mockImplementation(async (method) => {
      if (method === "providers.list")
        throw new RetryableTransportError({
          code: "RPC_ERROR",
          message: "dial failed",
          requestId: "req-providers",
          method,
          fatalDetails: null,
          replaySafetyFromKey: false,
        });
      return CREATED;
    });
    const flags = { sandbox: true, team: "acme", harness: "traycer" };
    const error = await rejection(
      run({ ...flags, profile: "ambient", idempotencyKey: "personal" }),
    );
    expect(epicCreateCalls()).toHaveLength(0);

    expect(createSandboxMock).not.toHaveBeenCalled();
    await run({ ...flags, idempotencyKey: "implicit" });
    expect(sentCreate(0).chat?.initialMessage).toMatchObject({
      settings: { profileId: null },
      accountContext: { type: "TEAM", teamId: "team-acme" },
    });
    expect(error.message).toContain("the team pays for Traycer");
  });

  it("binds an omitted profile to the known sandbox owner and refuses ambient before creating a second sandbox", async () => {
    openTeamSandbox();
    rpcMock.mockImplementation(async (method) =>
      method === "providers.list"
        ? { providers: [], traycerProfileScope: "owner-team" }
        : CREATED,
    );
    const flags = { sandbox: true, team: "acme", harness: "traycer" };
    await run(flags);
    expect(sentCreate(0).chat?.initialMessage).toMatchObject({
      settings: { profileId: "traycer:team:team-acme" },
      accountContext: { type: "TEAM", teamId: "team-acme" },
    });
    await expect(run({ ...flags, profile: "ambient" })).rejects.toThrow(
      "the team pays for Traycer",
    );
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    expect(epicCreateCalls()).toHaveLength(1);
  });

  it("bills the named team and passes the command's harness selection", async () => {
    openTeamSandbox();

    await run({ sandbox: true, team: "acme" });
    expect(planMock).toHaveBeenCalledWith(
      expect.anything(),
      "acme",
      expect.objectContaining(SANDBOX_SELECTION),
      expect.objectContaining({ humanRequired: expect.any(Function) }),
    );
    expect(readyMock).toHaveBeenCalledWith(
      expect.anything(),
      "host-sbx-1",
      acceptedSandbox(),
      expect.objectContaining(SANDBOX_SELECTION),
    );
    const request = sentCreate(0);
    expect(request.epic.createdBy).toBe(TASK_CLOUD_EMAIL);
    expect(request.owner).toEqual({ kind: "team", teamId: "team-acme" });
    expect(request.chat?.initialMessage?.accountContext).toEqual({
      type: "TEAM",
      teamId: "team-acme",
    });
  });

  it("keeps the persisted plan and Task id so a lost create can be retried", async () => {
    createSandboxMock.mockRejectedValueOnce(
      cliError({
        code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
        message:
          "traycer: couldn't confirm the sandbox was created. Run the same command to check again.",
        details: null,
        exitCode: 1,
      }),
    );
    const error = await rejection(
      run({ sandbox: true, idempotencyKey: "retry-1" }),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(openMock).not.toHaveBeenCalled();

    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "retry-1",
    );
    const first = await readTaskCreateKey(recordPath, Date.now());
    expect(first.kind).toBe("sandbox");
    if (first.kind !== "sandbox") throw new Error("expected sandbox record");
    expect(first.record.hostId).toBeNull();
    expect(first.record.plan).toEqual(PLAN);
    expect(createSandboxMock.mock.calls[0][2]).toBe(first.record.taskId);

    createSandboxMock.mockResolvedValue(acceptedSandbox());
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    const result = await run({ sandbox: true, idempotencyKey: "retry-1" });
    expect(planMock).toHaveBeenCalledTimes(1);
    expect(createSandboxMock).toHaveBeenCalledTimes(2);
    expect(createSandboxMock.mock.calls[1][2]).toBe(first.record.taskId);
    expect(result.data).toMatchObject({
      taskId: first.record.taskId,
      agentId: first.record.agentId,
      alreadyCreated: false,
      sandboxName: PLAN.name,
    });
  });

  it("starts a distinct sandbox for two identical unkeyed --sandbox successes", async () => {
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    const first = await run({ sandbox: true });
    const second = await run({ sandbox: true });
    expect(createSandboxMock).toHaveBeenCalledTimes(2);
    const firstKey = createSandboxMock.mock.calls[0][2];
    const secondKey = createSandboxMock.mock.calls[1][2];
    expect(firstKey).not.toBe(secondKey);
    expect(first.data).toMatchObject({
      taskId: firstKey,
      alreadyCreated: false,
    });
    expect(second.data).toMatchObject({
      taskId: secondKey,
      alreadyCreated: false,
    });
    expect(sentCreate(0).epic.id).toBe(firstKey);
    expect(sentCreate(1).epic.id).toBe(secondKey);
  });

  it("replays an explicit keyed sandbox success without a second create", async () => {
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    await run({
      sandbox: true,
      idempotencyKey: "replay-1",
    });
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    const firstKey = createSandboxMock.mock.calls[0][2];
    const created = sentCreate(0);
    const chat = created.chat;
    if (chat === undefined || chat === null) {
      throw new Error("expected chat seed");
    }
    const second = await run({
      sandbox: true,
      idempotencyKey: "replay-1",
    });
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    expect(readyMock).toHaveBeenCalledTimes(1);
    expect(created.epic.id).toBe(firstKey);
    expect(second.data).toMatchObject({
      taskId: firstKey,
      agentId: chat.chatId,
      alreadyCreated: true,
      sandboxName: PLAN.name,
    });
  });

  it("mints a fresh cloud key after TaskSandboxNeedsFreshKeyError", async () => {
    createSandboxMock.mockRejectedValueOnce(
      new TaskSandboxNeedsFreshKeyError(
        "couldn't create the sandbox (insufficient_credit).",
      ),
    );
    await expectFreshCreateKey();
  });

  it("mints a fresh cloud key when readiness rejects the accepted sandbox as terminal", async () => {
    readyMock.mockRejectedValueOnce(
      new TaskSandboxNeedsFreshKeyError("the sandbox is no longer available."),
    );
    await expectFreshCreateKey();
  });

  async function expectFreshCreateKey() {
    const error = await rejection(
      run({ sandbox: true, idempotencyKey: "fresh-1" }),
    );
    expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    const spentKey = createSandboxMock.mock.calls[0][2];
    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "fresh-1",
    );
    expect(await readTaskCreateKey(recordPath, Date.now())).toEqual({
      kind: "absent",
    });

    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    const result = await run({ sandbox: true, idempotencyKey: "fresh-1" });
    expect(createSandboxMock).toHaveBeenCalledTimes(2);
    const nextKey = createSandboxMock.mock.calls[1][2];
    expect(nextKey).not.toBe(spentKey);
    expect(result.data).toMatchObject({
      taskId: nextKey,
      alreadyCreated: false,
    });
  }

  it("keeps the sandbox record when the wake fails", async () => {
    readyMock.mockRejectedValueOnce(
      cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message:
          "traycer: couldn't wake the sandbox (resume:provider-timeout).",
        details: null,
        exitCode: 1,
      }),
    );
    const error = await rejection(
      run({ sandbox: true, idempotencyKey: "ready-1" }),
    );
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.message).toContain("couldn't wake the sandbox");
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "ready-1",
    );
    const kept = await readTaskCreateKey(recordPath, Date.now());
    expect(kept.kind).toBe("sandbox");
    if (kept.kind !== "sandbox") throw new Error("expected sandbox record");
    expect(kept.record.hostId).toBe("host-sbx-1");
    expect(kept.record.taskId).toBe(createSandboxMock.mock.calls[0][2]);
  });

  it("keeps and reuses the purchased sandbox after readiness rejects the bearer", async () => {
    readyMock.mockRejectedValueOnce(
      cliError({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "traycer: sign in again with `traycer login`, then retry.",
        details: null,
        exitCode: 1,
      }),
    );

    const firstError = await rejection(
      run({ sandbox: true, idempotencyKey: "auth-ready-1" }),
    );
    expect(firstError.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(firstError).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(createSandboxMock).toHaveBeenCalledTimes(1);

    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "auth-ready-1",
    );
    const kept = await readTaskCreateKey(recordPath, Date.now());
    expect(kept.kind).toBe("sandbox");
    if (kept.kind !== "sandbox") throw new Error("expected sandbox record");
    expect(kept.record.hostId).toBe("host-sbx-1");

    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    const result = await run({ sandbox: true, idempotencyKey: "auth-ready-1" });

    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      taskId: kept.record.taskId,
      alreadyCreated: false,
      sandboxName: PLAN.name,
    });
  });

  it("keeps the sandbox record when a list read cannot place the sandbox", async () => {
    readyMock.mockRejectedValueOnce(
      cliError({
        code: CLI_ERROR_CODES.HOST_UNREACHABLE,
        message: "traycer: couldn't reach the requested computer.",
        details: null,
        exitCode: 1,
      }),
    );
    const error = await rejection(
      run({ sandbox: true, idempotencyKey: "list-1" }),
    );
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "list-1",
    );
    const kept = await readTaskCreateKey(recordPath, Date.now());
    expect(kept.kind).toBe("sandbox");
    if (kept.kind !== "sandbox") throw new Error("expected sandbox record");
    expect(kept.record.hostId).toBe("host-sbx-1");
  });

  it("resumes a transition-conflict purchase without a second create POST", async () => {
    createSandboxMock.mockRejectedValueOnce(
      new TaskSandboxCreatedRefusal(
        "couldn't create the sandbox (sandbox_transition_conflict).",
        "host-sbx-1",
      ),
    );
    const error = await rejection(
      run({ sandbox: true, idempotencyKey: "conflict-1" }),
    );
    expect(error).toBeInstanceOf(TaskSandboxCreatedRefusal);
    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "conflict-1",
    );
    const first = await readTaskCreateKey(recordPath, Date.now());
    expect(first.kind).toBe("sandbox");
    if (first.kind !== "sandbox") throw new Error("expected sandbox record");
    expect(first.record.hostId).toBe("host-sbx-1");

    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    const result = await run({ sandbox: true, idempotencyKey: "conflict-1" });
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    expect(readyMock).toHaveBeenCalledWith(
      expect.anything(),
      "host-sbx-1",
      null,
      expect.objectContaining(SANDBOX_SELECTION),
    );
    expect(result.data).toMatchObject({
      taskId: first.record.taskId,
      alreadyCreated: false,
      sandboxName: PLAN.name,
    });
  });

  it("keeps a purchased sandbox record past the create-key TTL", async () => {
    createSandboxMock.mockRejectedValueOnce(
      cliError({
        code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
        message:
          "traycer: couldn't confirm the sandbox was created. Run the same command to check again.",
        details: null,
        exitCode: 1,
      }),
    );
    await rejection(run({ sandbox: true, idempotencyKey: "ttl-1" }));
    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "ttl-1",
    );
    const first = await readTaskCreateKey(recordPath, Date.now());
    expect(first.kind).toBe("sandbox");
    if (first.kind !== "sandbox") throw new Error("expected sandbox record");
    await writeTaskCreateKey(recordPath, {
      ...first.record,
      hostId: "host-sbx-1",
      writtenAt: Date.now() - TASK_CREATE_KEY_TTL_MS - 1,
    });
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    const result = await run({ sandbox: true, idempotencyKey: "ttl-1" });
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    expect(readyMock).toHaveBeenCalledWith(
      expect.anything(),
      "host-sbx-1",
      null,
      expect.objectContaining(SANDBOX_SELECTION),
    );
    expect(result.data).toMatchObject({
      taskId: first.record.taskId,
      alreadyCreated: false,
      sandboxName: PLAN.name,
    });
  });

  it.each([
    {
      label: "an explicit ambient profile",
      change: { profile: "ambient" },
      key: "fp-profile",
    },
    {
      label: "an explicit full_access permission mode",
      change: { permissionMode: "full_access" },
      key: "fp-permission",
    },
    {
      label: "an explicit empty title",
      change: { title: "" },
      key: "fp-title",
    },
  ] satisfies readonly {
    readonly label: string;
    readonly change: Partial<Flags>;
    readonly key: string;
  }[])(
    "refuses a keyed sandbox replay that changes $label, without a second purchase",
    async ({ change, key }) => {
      openMock.mockResolvedValue(
        placementFor({
          hostId: "host-sbx-1",
          teamId: null,
          createdBy: TASK_CLOUD_EMAIL,
        }),
      );
      await run({ sandbox: true, idempotencyKey: key });
      const error = await rejection(
        run({ sandbox: true, idempotencyKey: key, ...change }),
      );
      expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      expect(error.message).toContain("different options");
      expect(createSandboxMock).toHaveBeenCalledTimes(1);
      expect(epicCreateCalls()).toHaveLength(1);
    },
  );

  it.each([
    {
      label: "an explicit --idempotency-key",
      idempotencyKey: "lost-1",
    },
    {
      label: "no explicit key",
      idempotencyKey: null,
    },
  ] satisfies readonly {
    readonly label: string;
    readonly idempotencyKey: string | null;
  }[])(
    "keeps a structured sandbox-purchase intent after a lost create with $label, and the same --sandbox retry refuses without buying",
    async ({ idempotencyKey }) => {
      openMock.mockResolvedValue(
        placementFor({
          hostId: "host-sbx-1",
          teamId: null,
          createdBy: TASK_CLOUD_EMAIL,
        }),
      );
      failEpicCreate();
      const error = await rejection(run({ sandbox: true, idempotencyKey }));
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
      expect(error.message).toContain("Check your Task list");
      expect(error.message).toContain("`--host host-sbx-1`");
      expect(error.message).toContain("fresh `--idempotency-key`");
      const files = (await readdir(keysDir.current)).filter((name) =>
        name.endsWith(".json"),
      );
      expect(files).toHaveLength(1);
      const recordPath = join(keysDir.current, files[0]);
      const first = await readTaskCreateKey(recordPath, Date.now());
      expect(first.kind).toBe("intent");
      if (first.kind !== "intent") throw new Error("expected intent record");
      expect(first.record.fingerprintVersion).toBe(2);
      expect(first.record.sandboxPurchase).toEqual({
        hostId: "host-sbx-1",
        plan: PLAN,
      });
      expect(createSandboxMock).toHaveBeenCalledTimes(1);
      expect(epicCreateCalls()).toHaveLength(1);

      await writeTaskCreateKey(recordPath, {
        ...first.record,
        writtenAt: Date.now() - TASK_CREATE_KEY_TTL_MS - 1,
      });
      const retry = await rejection(run({ sandbox: true, idempotencyKey }));
      expect(retry.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
      expect(retry.message).toContain("`--host host-sbx-1`");
      expect(retry.message).toContain("fresh `--idempotency-key`");
      expect(createSandboxMock).toHaveBeenCalledTimes(1);
      expect(epicCreateCalls()).toHaveLength(1);
      expect(planMock).toHaveBeenCalledTimes(1);
      expect(cloudMock).toHaveBeenCalledTimes(1);
    },
  );

  it("recovers the purchased sandbox with --host and a fresh key, leaving the structured intent", async () => {
    openMock.mockResolvedValue(
      placementFor({
        hostId: "host-sbx-1",
        teamId: null,
        createdBy: TASK_CLOUD_EMAIL,
      }),
    );
    failEpicCreate();
    await rejection(run({ sandbox: true, idempotencyKey: "lost-2" }));
    const originalPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "lost-2",
    );
    const named = taskHost("host-sbx-1", PLAN.name, {
      kind: "sandbox",
      sandboxState: "awake",
    });
    hostsMock.mockResolvedValue(taskDirectory([named]));
    readyMock.mockResolvedValue(named);
    restoreEpicCreate();
    const recovered = await run({
      host: "host-sbx-1",
      idempotencyKey: "fresh-1",
    });
    expect(createSandboxMock).toHaveBeenCalledTimes(1);
    expect(epicCreateCalls()).toHaveLength(2);
    expect(recovered.data).toMatchObject({
      taskId: sentCreate(1).epic.id,
      alreadyCreated: false,
      sandboxName: PLAN.name,
    });
    const kept = await readTaskCreateKey(originalPath, Date.now());
    expect(kept.kind).toBe("intent");
    if (kept.kind !== "intent") throw new Error("expected intent record");
    expect(kept.record.sandboxPurchase).toEqual({
      hostId: "host-sbx-1",
      plan: PLAN,
    });
  });

  it("refuses a legacy sandbox-purchase intent without buying again", async () => {
    const recordPath = taskCreateKeyRecordPath(
      keysDir.current,
      AUTH.userId,
      "legacy-true",
    );
    await writeTaskCreateKey(recordPath, {
      state: "intent",
      sandboxPurchase: true,
      taskId: "task-legacy",
      agentId: "chat-legacy",
      fingerprint: "unused",
      writtenAt: Date.now(),
    });
    const error = await rejection(
      run({ sandbox: true, idempotencyKey: "legacy-true" }),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(error.message).toContain("task-legacy");
    expect(error.message).toContain(
      "`--host` followed by the sandbox ID from your sandbox list",
    );
    expect(createSandboxMock).not.toHaveBeenCalled();
    expect(planMock).not.toHaveBeenCalled();
    expect(cloudMock).not.toHaveBeenCalled();
    expect(epicCreateCalls()).toHaveLength(0);
  });
});
