/**
 * Sandbox plan quote, create retry key, and wake for `task create --sandbox`.
 * Catalogue, create, list and verb calls are faked; no live IAP or control plane.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SandboxCatalogue,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_PROVIDER_FAILED,
  SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
} from "@traycer/protocol/host/sandbox-control";
import {
  createSandboxViaHttp,
  ensureSandboxAwake,
  fetchSandboxCatalogueViaHttp,
  fetchTraycerModelsViaHttp,
  listSandboxesViaHttpWithSignal,
  runSandboxVerbViaHttpWithSignal,
  SANDBOX_WAKE_TIMEOUT_DETAIL,
  type SandboxCreateFetchResult,
  type SandboxLifecycleVerbFetchResult,
} from "../../../../shared/host-client/sandbox-control";
import { fetchTeamEnvironmentViaHttp } from "../../../../shared/host-client/sandbox-secrets";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import { noopLogger } from "../../logger";
import type { TaskSandboxPlan } from "../../store/task-create-keys";
import {
  fetchRegisteredHostsUnpinned,
  fetchRegisteredHostsUnpinnedWithSignal,
  type HostListFetchResult,
} from "../../../../shared/host-client/remote-fetcher";
import { HOST_CONNECT_WAIT_MS } from "../task-placement";
import {
  createTaskSandbox,
  planTaskSandbox,
  readyTaskSandbox,
  TaskSandboxCreatedRefusal,
  TaskSandboxNeedsFreshKeyError,
} from "../task-sandbox";
import {
  hostRow,
  SANDBOX_SELECTION,
  TASK_CLOUD_EMAIL,
  taskCloud,
  taskCloudWithState,
} from "./task-cloud-test-support";

vi.mock("../iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "iap-token-fixture"),
}));

vi.mock(
  "../../../../shared/host-client/remote-fetcher",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-client/remote-fetcher")
      >();
    return {
      ...actual,
      fetchRegisteredHostsUnpinned: vi.fn(),
      fetchRegisteredHostsUnpinnedWithSignal: vi.fn(),
    };
  },
);

vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  return { ...actual, setTimeout: vi.fn(async () => undefined) };
});

vi.mock(
  "../../../../shared/host-client/sandbox-control",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-client/sandbox-control")
      >();
    return {
      ...actual,
      fetchSandboxCatalogueViaHttp: vi.fn(),
      fetchTraycerModelsViaHttp: vi.fn(),
      createSandboxViaHttp: vi.fn(),
      listSandboxesViaHttpWithSignal: vi.fn(),
      runSandboxVerbViaHttpWithSignal: vi.fn(),
      ensureSandboxAwake: vi.fn((deps) => actual.ensureSandboxAwake(deps)),
    };
  },
);

vi.mock(
  "../../../../shared/host-client/sandbox-secrets",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-client/sandbox-secrets")
      >();
    return { ...actual, fetchTeamEnvironmentViaHttp: vi.fn() };
  },
);

const catalogueMock = vi.mocked(fetchSandboxCatalogueViaHttp);
const modelsMock = vi.mocked(fetchTraycerModelsViaHttp);
const createMock = vi.mocked(createSandboxViaHttp);
const listMock = vi.mocked(listSandboxesViaHttpWithSignal);
const verbMock = vi.mocked(runSandboxVerbViaHttpWithSignal);
const awakeMock = vi.mocked(ensureSandboxAwake);
const teamEnvMock = vi.mocked(fetchTeamEnvironmentViaHttp);
const waitMock = vi.mocked(fetchRegisteredHostsUnpinnedWithSignal);
const hostsMock = vi.mocked(fetchRegisteredHostsUnpinned);

function catalogue(): SandboxCatalogue {
  return {
    providers: [
      {
        provider: "firecracker",
        os: ["linux"],
        createBudgetMs: 480_000,
        shape: {
          cpuMin: 1,
          cpuMax: 16,
          cpuStep: 1,
          memoryPerCpuMinMb: 1024,
          memoryPerCpuMaxMb: 8192,
          memoryMinMb: 1024,
          memoryMaxMb: 65536,
          memoryStepMb: 1024,
          diskMinMb: 10240,
          diskStepMb: 1024,
          diskMaxMb: 102400,
          diskDefaultMb: 20480,
        },
        shapes: null,
        suspendFidelity: "memory",
        stoppedStorage: "snapshot",
        wakeClass: "resume",
        dockerInGuest: true,
        creatable: true,
        notCreatableReason: null,
        regions: [
          {
            id: "us-east",
            label: "US East",
            pricing: null,
            fromPriceMcPerHour: { awakeMc: 80, suspendedMc: 4, stoppedMc: 2 },
          },
        ],
      },
    ],
  };
}

function summary(overrides: Partial<SandboxSummary>): SandboxSummary {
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
    ...overrides,
  };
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

const CONNECTABLE = hostRow("host-sbx-1", "sandbox-plan", {
  kind: "sandbox",
  sandboxState: "awake",
});

function createOk(sandbox: SandboxSummary): SandboxCreateFetchResult {
  return {
    kind: "ok",
    accepted: {
      sandboxId: sandbox.id,
      hostId: sandbox.hostId,
      sandbox,
    },
  };
}

function refusedAnswer(fields: {
  readonly code: string;
  readonly status: number;
}): Extract<SandboxCreateFetchResult, { kind: "refused" }> {
  return {
    kind: "refused",
    status: fields.status,
    code: fields.code,
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

beforeEach(() => {
  listMock.mockReset();
  catalogueMock.mockResolvedValue({ kind: "ok", catalogue: catalogue() });
  teamEnvMock.mockResolvedValue({
    kind: "ok",
    environmentId: "env-acme",
  });
  waitMock
    .mockReset()
    .mockResolvedValue({ kind: "ok", response: { hosts: [CONNECTABLE] } });
  hostsMock
    .mockReset()
    .mockResolvedValue({ kind: "ok", response: { hosts: [] } });
});

afterEach(() => {
  vi.clearAllMocks();
});

async function rejection(run: () => unknown): Promise<CliError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("expected a CliError");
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

describe("planTaskSandbox", () => {
  it("uses the adopted same-family bearer for both catalogue and team environment reads", async () => {
    let syncReads = 0;
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => (syncReads < 2 ? "bearer-A" : "bearer-B"),
      async () => {
        syncReads += 1;
        return "valid";
      },
      () => undefined,
      undefined,
    );

    await planTaskSandbox(cloud, "acme", SANDBOX_SELECTION);

    expect(catalogueMock).toHaveBeenCalledWith(
      "https://server.traycer.ai",
      "bearer-B",
      "iap-token-fixture",
      null,
    );
    expect(teamEnvMock).toHaveBeenCalledWith(
      "https://authn.test",
      "bearer-B",
      "team-acme",
    );
  });

  it("does not start catalogue work when the second credential read finds a different family", async () => {
    let reads = 0;
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "tok",
      async () => {
        reads += 1;
        return reads === 1 ? "valid" : "lost";
      },
      () => undefined,
      undefined,
    );

    const error = await rejection(() =>
      planTaskSandbox(cloud, "acme", SANDBOX_SELECTION),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(reads).toBe(2);
    expect(catalogueMock).not.toHaveBeenCalled();
  });

  it("quotes the default Linux size for a personal sandbox", async () => {
    const plan = await planTaskSandbox(
      taskCloud(TASK_CLOUD_EMAIL),
      null,
      SANDBOX_SELECTION,
    );
    expect(plan.teamId).toBeNull();
    expect(plan.environmentId).toBeNull();
    expect(plan.quote).toMatch(/Linux/);
    expect(plan.quote).toMatch(/vCPU/);
    expect(plan.quote).toMatch(/credits\/hour/);
    expect(plan.shape.os).toBe("linux");
    expect(plan.shape.region).toBe("us-east");
    expect(teamEnvMock).not.toHaveBeenCalled();
    expect(modelsMock).not.toHaveBeenCalled();
  });

  it("bills a team slug the person belongs to", async () => {
    const plan = await planTaskSandbox(
      taskCloud(TASK_CLOUD_EMAIL),
      "acme",
      SANDBOX_SELECTION,
    );
    expect(plan.teamId).toBe("team-acme");
    expect(plan.environmentId).toBe("env-acme");
    expect(teamEnvMock).toHaveBeenCalledWith(
      "https://authn.test",
      "tok",
      "team-acme",
    );
    expect(modelsMock).not.toHaveBeenCalled();
  });

  it("refuses a team slug the person does not belong to", async () => {
    const error = await rejection(() =>
      planTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), "other", SANDBOX_SELECTION),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.NOT_FOUND);
    expect(error.message).toContain("--sandbox --team");
    expect(catalogueMock).not.toHaveBeenCalled();
    expect(modelsMock).not.toHaveBeenCalled();
  });

  it("blocks a paid sandbox when the models endpoint fails", async () => {
    modelsMock.mockResolvedValue({
      kind: "network-error",
      detail: "timeout",
    });
    const error = await rejection(() =>
      planTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), null, {
        harnessId: "traycer",
        model: "some-model",
      }),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.message).toContain("couldn't check which models");
    expect(createMock).not.toHaveBeenCalled();
  });
});

describe("createTaskSandbox", () => {
  it("sends the Task id as the cloud create key and as the task the sandbox is for, and prints the quote", async () => {
    const accepted = summary({ hostId: "host-sbx-1" });
    createMock.mockResolvedValue({
      kind: "ok",
      accepted: {
        sandboxId: accepted.id,
        hostId: accepted.hostId,
        sandbox: accepted,
      },
    });
    const context = ctx();
    expect(
      await createTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        PLAN,
        "task-1",
        context,
      ),
    ).toEqual(accepted);
    expect(createMock).toHaveBeenCalledTimes(1);
    const request = createMock.mock.calls[0][3];
    expect(request.clientRequestId).toBe("task-1");
    expect(request.createdByTaskId).toBe("task-1");
    expect(request.displayName).toBe(PLAN.name);
    expect(context.output.humanRequired).toHaveBeenCalledWith(
      `${PLAN.name} · ${PLAN.quote}`,
    );
  });

  it("keeps the create unknown on a lost answer so a rerun can reuse the key", async () => {
    createMock.mockResolvedValue({
      kind: "network-error",
      detail: "timeout",
    });
    const error = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(error.message).toContain("Run the same command");
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
  });

  it("needs a fresh key on a typed 402 insufficient-credit refusal", async () => {
    createMock.mockResolvedValue(
      refusedAnswer({
        code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
        status: 402,
      }),
    );
    const error = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );
    expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.message).toContain("insufficient_credit");
  });

  it.each([
    {
      code: SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
      status: 400,
    },
    {
      code: SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
      status: 503,
    },
    {
      code: SANDBOX_REFUSAL_CODE_NOT_FOUND,
      status: 404,
    },
    {
      code: SANDBOX_REFUSAL_CODE_PROVIDER_FAILED,
      status: 502,
    },
  ] as const)(
    "needs a fresh key on a typed $status $code refusal",
    async (refusal) => {
      createMock.mockResolvedValue(
        refusedAnswer({ code: refusal.code, status: refusal.status }),
      );
      const error = await rejection(() =>
        createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
      );
      expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
      expect(error.message).toContain(refusal.code);
    },
  );

  it("needs a fresh key when a 200 create summary is already failed", async () => {
    createMock.mockResolvedValue(createOk(summary({ state: "failed" })));
    const error = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );
    expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.message).toContain("no longer available");
  });

  it("resumes from a transition-conflict that already named the purchased host", async () => {
    createMock.mockResolvedValue({
      ...refusedAnswer({
        code: SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
        status: 409,
      }),
      createdSandbox: { sandboxId: "sbx_1", hostId: "host-sbx-1" },
    });
    const error = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );
    expect(error).toBeInstanceOf(TaskSandboxCreatedRefusal);
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    if (!(error instanceof TaskSandboxCreatedRefusal)) {
      throw new Error("expected TaskSandboxCreatedRefusal");
    }
    expect(error.hostId).toBe("host-sbx-1");
    expect(error.message).toContain("sandbox_transition_conflict");
  });

  it("needs a fresh key when a 200 destroyed replay follows an unclear first response", async () => {
    createMock.mockResolvedValueOnce({
      kind: "network-error",
      detail: "timeout",
    });
    const unclear = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );
    expect(unclear.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(unclear).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);

    createMock.mockResolvedValueOnce(createOk(summary({ state: "destroyed" })));
    const replay = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );
    expect(replay).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(replay.message).toContain("no longer available");
  });
});

describe("readyTaskSandbox", () => {
  it("aborts an in-flight wake verb when the wake budget expires", async () => {
    vi.useFakeTimers();
    const wakeStarted = deferred<void>();
    const wakeResult = deferred<SandboxLifecycleVerbFetchResult>();
    const wakeSignal: { value: AbortSignal | null } = { value: null };
    verbMock.mockImplementation(
      (_base, _bearer, _proxy, _id, _verb, _gesture, _timeout, signal) => {
        wakeSignal.value = signal;
        wakeStarted.resolve(undefined);
        return wakeResult.promise;
      },
    );

    try {
      const pending = rejection(() =>
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          "host-sbx-1",
          summary({ state: "suspended", hostId: "host-sbx-1" }),
          null,
        ),
      );
      await wakeStarted.promise;
      await vi.advanceTimersByTimeAsync(120_000);

      const error = await pending;
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
      expect(wakeSignal.value?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts an in-flight sandbox list poll when the wake budget expires", async () => {
    vi.useFakeTimers();
    const pollStarted = deferred<void>();
    let pollSignal: AbortSignal | null | undefined;
    listMock.mockImplementation((_url, _bearer, _proxy, signal) => {
      pollSignal = signal;
      return new Promise((resolve) => {
        if (signal === null) throw new Error("poll signal was not provided");
        signal.addEventListener(
          "abort",
          () => resolve({ kind: "network-error", detail: "poll aborted" }),
          { once: true },
        );
        pollStarted.resolve(undefined);
      });
    });

    try {
      const pending = rejection(() =>
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          "host-sbx-1",
          summary({ state: "resuming", hostId: "host-sbx-1" }),
          SANDBOX_SELECTION,
        ),
      );
      await pollStarted.promise;
      await vi.advanceTimersByTimeAsync(120_000);

      const error = await pending;
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
      expect(pollSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { allowance: undefined, readyAfterMs: 12 * 60_000 },
    { allowance: 28 * 60_000, readyAfterMs: 19 * 60_000 },
  ])(
    "can join a Windows create with a row allowance of $allowance",
    async ({ allowance, readyAfterMs }) => {
      vi.useFakeTimers();
      const polling = deferred<void>();
      const row = summary({
        state: "creating",
        provider: "gce-windows",
        os: "windows",
        ...(allowance === undefined ? {} : { wakeBudgetMs: allowance }),
      });
      listMock.mockImplementation(async (_url, _bearer, _proxy, signal) => {
        polling.resolve(undefined);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, readyAfterMs);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        if (signal?.aborted)
          return { kind: "network-error", detail: "poll aborted" };
        return {
          kind: "ok",
          response: { sandboxes: [{ ...row, state: "awake" }] },
        };
      });

      try {
        const ready = readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          row.hostId,
          row,
          null,
        );
        const connected = expect(ready).resolves.toEqual(CONNECTABLE);
        await polling.promise;
        await vi.advanceTimersByTimeAsync(readyAfterMs);
        await connected;
        expect(verbMock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("does not send a wake verb for an already awake sandbox", async () => {
    const accepted = summary({ state: "awake", hostId: "host-sbx-1" });
    expect(
      await readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        accepted,
        SANDBOX_SELECTION,
      ),
    ).toEqual(CONNECTABLE);
    expect(verbMock).not.toHaveBeenCalled();
    expect(catalogueMock).not.toHaveBeenCalled();
    expect(modelsMock).not.toHaveBeenCalled();
    expect(waitMock).toHaveBeenCalledOnce();
  });

  describe("reported setup failure", () => {
    const offline: HostListFetchResult = {
      kind: "ok",
      response: {
        hosts: [
          {
            ...CONNECTABLE,
            status: { ...CONNECTABLE.status, connectivity: "offline" },
          },
        ],
      },
    };
    beforeEach(() => {
      hostsMock.mockResolvedValue(offline);
    });
    function place() {
      return readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        summary({ guestConfigured: false }),
        SANDBOX_SELECTION,
      );
    }
    it("rechecks the same sandbox after reconnection before allowing placement", async () => {
      waitMock.mockResolvedValueOnce(offline);
      listMock.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [
            summary({ id: "other", guestConfigured: false }),
            summary({ guestConfigured: true }),
          ],
        },
      });
      await expect(place()).resolves.toEqual(CONNECTABLE);
      expect(waitMock).toHaveBeenCalledTimes(2);
      expect(listMock).toHaveBeenCalledOnce();
    });
    it("refuses a setup failure that persists across reconnect", async () => {
      listMock.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [summary({ guestConfigured: false })] },
      });
      await expect(place()).rejects.toThrow("sandbox setup didn't finish");
    });
    it.each([
      summary({ frozen: true }),
      summary({ state: "suspended" }),
      summary({ id: "other" }),
      summary({ hostId: "other" }),
    ])("holds a changed target after reconnect %#", async (row) => {
      listMock.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [row] },
      });
      await expect(place()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      });
    });
    it("holds placement on a failed post-connect read", async () => {
      listMock.mockResolvedValue({ kind: "network-error", detail: "timeout" });
      await expect(place()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      });
    });
    it("waits out a continued outage without reading stale setup again", async () => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(0);
      try {
        waitMock.mockImplementation(async () => {
          clock.mockReturnValue(HOST_CONNECT_WAIT_MS + 1);
          return offline;
        });
        await expect(place()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_UNREACHABLE,
        });
        expect(listMock).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    });
    it.each([401, 403] as const)(
      "preserves a directory refusal (%i)",
      async (status) => {
        hostsMock.mockResolvedValue({ kind: "unauthorized", status });
        await expect(place()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.AUTH_REJECTED,
        });
        expect(waitMock).not.toHaveBeenCalled();
      },
    );
    it("preserves a sign-in change on refresh", async () => {
      listMock.mockResolvedValue({ kind: "unauthorized", status: 401 });
      await expect(place()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
      });
    });
    it("retains the failure without explicit offline evidence", async () => {
      hostsMock.mockResolvedValue({ kind: "network-error" });
      await expect(place()).rejects.toThrow("sandbox setup didn't finish");
      expect(waitMock).not.toHaveBeenCalled();
    });
    it("refuses immediately when connectable", async () => {
      hostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [CONNECTABLE] },
      });
      await expect(place()).rejects.toThrow("sandbox setup didn't finish");
      expect(waitMock).not.toHaveBeenCalled();
    });
  });

  it("resumes a resting sandbox without reading the provisioning catalogue", async () => {
    const accepted = summary({
      id: "sbx_1",
      state: "suspended",
      hostId: "host-sbx-1",
    });
    verbMock.mockResolvedValue({
      kind: "ok",
      settled: true,
      state: "awake",
    });
    listMock
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [summary({ state: "resuming" })] },
      })
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [summary({ state: "awake" })] },
      });

    expect(
      await readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        accepted,
        SANDBOX_SELECTION,
      ),
    ).toEqual(CONNECTABLE);
    expect(catalogueMock).not.toHaveBeenCalled();
    expect(modelsMock).not.toHaveBeenCalled();
    expect(verbMock).toHaveBeenCalledTimes(1);
    expect(verbMock.mock.calls[0][3]).toBe("sbx_1");
    expect(verbMock.mock.calls[0][4]).toBe("resume");
    expect(waitMock).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "stopped",
      "start:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Try again in a few minutes.",
    ],
    ["stopped", "start:provider-timeout", "couldn't wake the sandbox."],
    [
      "suspended",
      "resume:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Try again in a few minutes.",
    ],
  ] as const)(
    "reports a typed wake refusal to task-sandbox for a %s sandbox with %s",
    async (state, failureCode, expected) => {
      const accepted = summary({ state, hostId: "host-sbx-1" });
      verbMock.mockResolvedValue({
        kind: "refused",
        status: 502,
        code: "provider_failed",
        reason: null,
        failureCode,
        shortfallMc: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: null,
      });

      const error = await rejection(() =>
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          "host-sbx-1",
          accepted,
          SANDBOX_SELECTION,
        ),
      );

      expect(error.message).toContain(expected);
      expect(verbMock).toHaveBeenCalledTimes(1);
      expect(verbMock.mock.calls[0][3]).toBe("sbx_1");
      expect(verbMock.mock.calls[0][4]).toBe(
        state === "stopped" ? "start" : "resume",
      );
    },
  );

  it("does not reset on a failed list read", async () => {
    listMock.mockResolvedValue({
      kind: "network-error",
      detail: "timeout",
    });
    const error = await rejection(() =>
      readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        null,
        SANDBOX_SELECTION,
      ),
    );
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
    expect(awakeMock).not.toHaveBeenCalled();
  });

  it("does not reset when the list is missing the sandbox", async () => {
    listMock.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    const error = await rejection(() =>
      readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        null,
        SANDBOX_SELECTION,
      ),
    );
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
    expect(awakeMock).not.toHaveBeenCalled();
  });

  it("does not reset when a later list read no longer includes the row", async () => {
    listMock.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    const error = await rejection(() =>
      readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        summary({ state: "creating", hostId: "host-sbx-1" }),
        SANDBOX_SELECTION,
      ),
    );
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
  });

  it("keeps the request on a recoverable readiness timeout", async () => {
    awakeMock.mockResolvedValueOnce({
      kind: "failed",
      detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
    });
    const error = await rejection(() =>
      readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        summary({ state: "resuming", hostId: "host-sbx-1" }),
        SANDBOX_SELECTION,
      ),
    );
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.message).toContain("Run the same command");
    expect(awakeMock.mock.calls[0][0].timeoutMs).toBe(120_000);
  });

  it("keeps the request when provisioning hits its deadline", async () => {
    awakeMock.mockResolvedValueOnce({
      kind: "failed",
      detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
    });
    const error = await rejection(() =>
      readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        summary({ state: "creating", hostId: "host-sbx-1" }),
        SANDBOX_SELECTION,
      ),
    );
    expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.message).toContain("Run the same command");
    expect(awakeMock.mock.calls[0][0].timeoutMs).toBe(360_000);
  });

  it("needs a fresh key when a ready sandbox is already destroyed", async () => {
    const error = await rejection(() =>
      readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        summary({ state: "destroyed", hostId: "host-sbx-1" }),
        SANDBOX_SELECTION,
      ),
    );
    expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.message).toContain("no longer available");
  });
});
