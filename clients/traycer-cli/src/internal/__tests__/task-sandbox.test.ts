/**
 * Sandbox plan quote, create retry key, and wake for `task create --sandbox`.
 * Catalogue, create, list and verb calls are faked; no live IAP or control plane.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  SandboxCatalogue,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_BUSY,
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
  SANDBOX_WAKE_TIMEOUT_DETAIL,
  fetchSandboxCatalogueViaHttp,
  fetchTraycerModelsViaHttp,
  listSandboxesViaHttpWithSignal,
  runSandboxVerbViaHttpWithSignal,
  WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
  type SandboxCreateFetchResult,
  type SandboxLifecycleVerbFetchResult,
} from "../../../../shared/host-client/sandbox-control";
import { fetchTeamEnvironmentViaHttp } from "../../../../shared/host-client/sandbox-secrets";
import { cliIapProxyToken } from "../iap-proxy-token";
import { withBoundedWaitProgress } from "../../runner/bounded-wait-progress";
import {
  CLI_ERROR_CODES,
  CliError,
  CommandCancelled,
} from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import { flushStdio, writeStderr } from "../../runner/std-write";
import { noopLogger } from "../../logger";
import type { TaskSandboxPlan } from "../../store/task-create-keys";
import { waitForTaskHost } from "../task-placement";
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
  summary,
  TASK_CLOUD_EMAIL,
  taskCloud,
  taskCloudWithState,
} from "./task-cloud-test-support";

vi.mock("../iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "iap-token-fixture"),
}));

vi.mock("../task-placement", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-placement")>();
  return { ...actual, waitForTaskHost: vi.fn() };
});

vi.mock("../../runner/std-write", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../runner/std-write")>();
  return {
    ...actual,
    writeStderr: vi.fn<(text: string) => void>(),
    flushStdio: vi.fn(async () => undefined),
  };
});

vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  return {
    ...actual,
    setTimeout: vi.fn(async (ms: number) => {
      if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
    }),
  };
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
const waitMock = vi.mocked(waitForTaskHost);
const stderrMock = vi.mocked(writeStderr);
const flushMock = vi.mocked(flushStdio);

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
  for (const variable of [
    "TRAYCER_AGENT_ID",
    "TRAYCER_EPIC_ID",
    "TRAYCER_AGENT_SESSION_CAPABILITY",
  ])
    vi.stubEnv(variable, undefined);
  listMock.mockReset();
  catalogueMock.mockResolvedValue({ kind: "ok", catalogue: catalogue() });
  teamEnvMock.mockResolvedValue({
    kind: "ok",
    environmentId: "env-acme",
  });
  waitMock.mockResolvedValue(CONNECTABLE);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  stderrMock.mockReset();
  flushMock.mockReset();
  vi.mocked(cliIapProxyToken).mockReset();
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
    expect(context.output.humanRequired).toHaveBeenCalledBefore(flushMock);
    expect(flushMock).toHaveBeenCalledBefore(createMock);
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

  it("preserves the provider failure code on a typed create refusal that needs a fresh key", async () => {
    createMock.mockResolvedValue({
      ...refusedAnswer({
        code: SANDBOX_REFUSAL_CODE_PROVIDER_FAILED,
        status: 502,
      }),
      failureCode: "create:boot-failed",
    });

    const error = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );

    expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.message).toContain("create:boot-failed");
  });

  it("needs a fresh key when a 200 create summary is already failed", async () => {
    createMock.mockResolvedValue(
      createOk(summary({ state: "failed", failureCode: "create:boot-failed" })),
    );
    const error = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );
    expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
    expect(error.message).toContain("the sandbox failed (create:boot-failed).");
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
  it("waits through a wake conflict and an unchanged row without another wake", async () => {
    const row = summary({ state: "suspended" });
    verbMock.mockResolvedValue(
      refusedAnswer({
        status: 409,
        code: SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
      }),
    );
    listMock
      .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [row] } })
      .mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [summary({ state: "awake" })] },
      });

    await expect(
      readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null),
    ).resolves.toMatchObject(CONNECTABLE);
    expect(verbMock).toHaveBeenCalledTimes(1);
    // A legacy wake is reconfirmed too: one more read after the host wait.
    expect(listMock).toHaveBeenCalledTimes(3);
  });

  it("keeps a different 409 wake refusal distinct from an in-progress wake", async () => {
    const row = summary({ state: "suspended" });
    verbMock.mockResolvedValue(
      refusedAnswer({
        status: 409,
        code: SANDBOX_REFUSAL_CODE_BUSY,
      }),
    );
    listMock.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [summary({ state: "awake" })] },
    });

    const error = await rejection(() =>
      readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null),
    );
    expect(error.message).toContain("couldn't wake the sandbox.");
    expect(listMock).not.toHaveBeenCalled();
  });

  it("looks up the cached proxy token again once a healthy queued wake has waited past an hour", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    vi.mocked(cliIapProxyToken).mockImplementation(async () =>
      Date.now() - start > 60 * 60_000 ? "proxy-new" : "proxy-old",
    );
    const row = summary({ state: "suspended", capacityWaitSupported: true });
    const queued = {
      ...row,
      state: "resuming" as const,
      wakeOperationId: "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11",
      capacityWait: {
        operationId: "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11",
        since: start,
      },
    };
    // The POST is bounded even when the queue lasts an hour. Its 202
    // names the operation the observer can follow through that wait.
    verbMock.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "resuming",
      wakeOperationId: queued.wakeOperationId,
    });
    // Each mocked sleep moves the clock by one poll interval, so the queue
    // stays healthy and answers until an hour has passed.
    listMock.mockImplementation(async () => {
      const waiting = Date.now() - start <= 60 * 60_000;
      return {
        kind: "ok",
        response: {
          sandboxes: [
            waiting
              ? queued
              : summary({
                  state: "awake",
                  wakeOperationId: queued.wakeOperationId,
                  lastTransitionAt: queued.lastTransitionAt + 1,
                }),
          ],
        },
      };
    });

    await readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null);

    const proxies = listMock.mock.calls.map(([, , proxy]) => proxy);
    expect(verbMock.mock.calls[0][2]).toBe("proxy-old");
    expect(proxies[0]).toBe("proxy-old");
    expect(proxies.at(-1)).toBe("proxy-new");
    expect(new Set(proxies)).toEqual(new Set(["proxy-old", "proxy-new"]));
  });

  describe("while observing a sandbox", () => {
    const POLL_INTERVAL_MS = 2_000;

    // Each delay advances the fake clock just as a real poll would.
    function pollsPast(limitMs: number): number {
      return Math.ceil(limitMs / POLL_INTERVAL_MS) + 1;
    }

    function answerRows(rows: readonly SandboxSummary[]): void {
      let read = 0;
      listMock.mockImplementation(async () => {
        const row = rows[Math.min(read, rows.length - 1)];
        read += 1;
        return { kind: "ok", response: { sandboxes: [row] } };
      });
    }

    it.each([
      { os: "linux", oldLimitMs: 6 * 60_000 },
      { os: "windows", oldLimitMs: WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS },
    ] as const)(
      "keeps waiting for a $os create past the old $oldLimitMs ms limit and ends ready",
      async ({ os, oldLimitMs }) => {
        vi.useFakeTimers();
        const start = Date.now();
        const row = summary({ state: "creating", os, hostId: "host-sbx-1" });
        const polls = pollsPast(oldLimitMs);
        answerRows([
          ...Array.from({ length: polls }, () => row),
          { ...row, state: "awake" },
        ]);

        expect(
          await readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            row.hostId,
            row,
            null,
          ),
        ).toMatchObject(CONNECTABLE);
        expect(listMock).toHaveBeenCalledTimes(polls + 2);
        expect(Date.now() - start).toBeGreaterThan(oldLimitMs);
        expect(verbMock).not.toHaveBeenCalled();
      },
    );

    it("ends with the code of a sandbox that failed while it was created", async () => {
      const row = summary({ state: "creating", hostId: "host-sbx-1" });
      answerRows([
        row,
        { ...row, state: "failed", failureCode: "create:boot-failed" },
      ]);

      const error = await rejection(() =>
        readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null),
      );

      expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
      expect(error.message).toContain(
        "the sandbox failed (create:boot-failed).",
      );
    });

    it("ends with the code of a wake that leaves the sandbox stopped again", async () => {
      const row = summary({ state: "suspended", hostId: "host-sbx-1" });
      verbMock.mockResolvedValue({ kind: "ok", settled: true, state: "awake" });
      answerRows([
        {
          ...row,
          state: "stopped",
          lastTransitionAt: row.lastTransitionAt + 1,
          operation: {
            at: row.lastTransitionAt,
            fromState: "suspended",
            state: "stopped",
            cause: "wake",
            outcomeCause: "failure",
            outcomeDetail: "resume:provider-timeout",
            actor: null,
            gesture: "send",
          },
        },
        { ...row, state: "awake", lastTransitionAt: row.lastTransitionAt + 2 },
      ]);

      const error = await rejection(() =>
        readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null),
      );

      expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
      expect(error.message).toContain(
        "couldn't wake the sandbox (resume:provider-timeout).",
      );
      expect(verbMock).toHaveBeenCalledTimes(1);
    });

    it("keeps a previous failure from settling a new wake after a lost reply", async () => {
      const row = summary({
        state: "stopped",
        failureCode: "start:old-failure",
      });
      verbMock.mockResolvedValue({ kind: "network-error", detail: "timeout" });
      answerRows([
        row,
        row,
        { ...row, state: "awake", lastTransitionAt: row.lastTransitionAt + 1 },
      ]);
      await expect(
        readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null),
      ).resolves.toMatchObject(CONNECTABLE);
      expect(verbMock).toHaveBeenCalledTimes(1);
    });

    describe("when the person stops the command", () => {
      const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

      function listenerCounts(): readonly number[] {
        return SIGNALS.map((signal) => process.listenerCount(signal));
      }

      it.each(SIGNALS)(
        "rejects with CommandCancelled for %s while the wake verb is pending and aborts it",
        async (signal) => {
          const before = listenerCounts();
          const wakeStarted = deferred<void>();
          const wakeSignal: { value: AbortSignal | null } = { value: null };
          verbMock.mockImplementation(
            (_base, _bearer, _proxy, _id, _verb, _gesture, _timeout, abort) => {
              wakeSignal.value = abort;
              wakeStarted.resolve(undefined);
              return new Promise<SandboxLifecycleVerbFetchResult>(
                () => undefined,
              );
            },
          );

          const pending = readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            "host-sbx-1",
            summary({ state: "suspended", hostId: "host-sbx-1" }),
            null,
          ).catch((error: unknown) => error);
          await wakeStarted.promise;
          process.emit(signal);

          const error = await pending;
          expect(error).toBeInstanceOf(CommandCancelled);
          if (!(error instanceof CommandCancelled)) throw error;
          expect(error.signal).toBe(signal);
          expect(wakeSignal.value?.aborted).toBe(true);
          expect(listenerCounts()).toEqual(before);
        },
      );

      it("aborts an in-flight sandbox list poll on SIGINT", async () => {
        const before = listenerCounts();
        const pollStarted = deferred<void>();
        const pollSignal: { value: AbortSignal | null } = { value: null };
        listMock.mockImplementation((_url, _bearer, _proxy, abort) => {
          pollSignal.value = abort;
          return new Promise((resolve) => {
            abort?.addEventListener(
              "abort",
              () => resolve({ kind: "network-error", detail: "poll aborted" }),
              { once: true },
            );
            pollStarted.resolve(undefined);
          });
        });

        const pending = readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          "host-sbx-1",
          summary({ state: "resuming", hostId: "host-sbx-1" }),
          null,
        ).catch((error: unknown) => error);
        await pollStarted.promise;
        process.emit("SIGINT");

        const error = await pending;
        expect(error).toBeInstanceOf(CommandCancelled);
        expect(pollSignal.value?.aborted).toBe(true);
        expect(listenerCounts()).toEqual(before);
      });

      it.each([
        { state: "creating", line: "is still being created." },
        { state: "starting", line: "is still starting." },
      ] as const)(
        "tells the person where a $state sandbox stands before it ends the wait",
        async ({ state, line }) => {
          const events: string[] = [];
          stderrMock.mockImplementation((text) => {
            events.push(`stderr:${text}`);
          });
          flushMock.mockImplementation(async () => {
            events.push("flush");
          });
          const pollStarted = deferred<void>();
          listMock.mockImplementation((_url, _bearer, _proxy, abort) => {
            return new Promise((resolve) => {
              abort?.addEventListener(
                "abort",
                () =>
                  resolve({ kind: "network-error", detail: "poll aborted" }),
                { once: true },
              );
              pollStarted.resolve(undefined);
            });
          });

          const pending = readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            "host-sbx-1",
            summary({ state, hostId: "host-sbx-1" }),
            null,
          ).then(
            () => {
              events.push("resolved");
            },
            (error: unknown) => {
              events.push("rejected");
              return error;
            },
          );
          await pollStarted.promise;
          process.emit("SIGINT");

          const error = await pending;
          expect(error).toBeInstanceOf(CommandCancelled);
          if (!(error instanceof CommandCancelled)) throw error;
          expect(error.signal).toBe("SIGINT");
          expect(events).toEqual([
            `stderr:Stopped waiting. build-box ${line}\n`,
            "rejected",
          ]);
        },
      );

      it.each([
        {
          settled: false,
          state: "resuming" as const,
          line: "is still resuming.",
        },
        { settled: true, state: "awake" as const, line: "is ready." },
        { settled: false, state: null, line: "is suspended." },
      ])(
        "reports the latest verb state ($state) when SIGINT arrives during the next sleep",
        async ({ settled, state, line }) => {
          const sleepEntered = deferred<void>();
          vi.mocked(sleep).mockImplementationOnce(() => {
            sleepEntered.resolve(undefined);
            return new Promise<never>(() => undefined);
          });
          verbMock.mockResolvedValue({ kind: "ok", settled, state });
          const pending = readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            "host-sbx-1",
            summary({ state: "suspended" }),
            null,
          );
          await sleepEntered.promise;
          process.emit("SIGINT");
          await expect(pending).rejects.toBeInstanceOf(CommandCancelled);
          expect(stderrMock.mock.calls).toEqual([
            [`Stopped waiting. build-box ${line}\n`],
          ]);
          expect(flushMock).not.toHaveBeenCalled();
          expect(listMock).not.toHaveBeenCalled();
        },
      );

      it("removes its signal listeners when the wait ends ready", async () => {
        // The legacy wake is reconfirmed after the host wait: one more read.
        listMock.mockResolvedValue({
          kind: "ok",
          response: {
            sandboxes: [summary({ state: "awake", hostId: "host-sbx-1" })],
          },
        });
        const before = listenerCounts();
        await readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          "host-sbx-1",
          summary({ state: "awake", hostId: "host-sbx-1" }),
          null,
        );
        expect(listenerCounts()).toEqual(before);
      });
    });

    describe("progress", () => {
      async function messagesOf(
        run: () => Promise<unknown>,
      ): Promise<(string | null)[]> {
        const messages: (string | null)[] = [];
        await withBoundedWaitProgress(
          (info) => messages.push(info.message),
          run,
        );
        return messages;
      }

      it("reports each state the wait observes once, and not awake", async () => {
        const row = summary({ state: "creating", hostId: "host-sbx-1" });
        answerRows([
          row,
          { ...row, state: "starting" },
          { ...row, state: "starting" },
          { ...row, state: "awake" },
        ]);

        const messages = await messagesOf(() =>
          readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null),
        );

        expect(messages).toEqual([
          "waiting for the sandbox to be ready (creating)",
          "waiting for the sandbox to be ready (starting)",
        ]);
      });

      describe("capacity wait", () => {
        const OPERATION_ID = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
        const supported = summary({
          state: "stopped",
          hostId: "host-sbx-1",
          capacityWaitSupported: true,
        });
        const queued: SandboxSummary = {
          ...supported,
          state: "starting",
          wakeOperationId: OPERATION_ID,
          capacityWait: { operationId: OPERATION_ID, since: 1_791_000_020_000 },
        };

        it("opts in on a supported row, says it is waiting for capacity with the cancel command, and sends one wake", async () => {
          verbMock.mockResolvedValue({
            kind: "ok",
            settled: false,
            state: "starting",
            wakeOperationId: OPERATION_ID,
          });
          answerRows([
            queued,
            queued,
            {
              ...supported,
              state: "awake",
              wakeOperationId: OPERATION_ID,
              lastTransitionAt: queued.lastTransitionAt + 1,
            },
          ]);

          const messages = await messagesOf(() =>
            readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              supported.hostId,
              supported,
              null,
            ),
          );

          expect(
            verbMock.mock.calls[0].filter((a) => typeof a === "boolean"),
          ).toEqual([true]);
          expect(verbMock).toHaveBeenCalledTimes(1);
          expect(messages).toContain(
            `Waiting for capacity. To cancel, run traycer sandbox cancel-wake ${supported.id} ${OPERATION_ID}`,
          );
        });

        it("does not opt in from an agent session that holds only the session capability, since it cannot run cancel-wake", async () => {
          vi.stubEnv("TRAYCER_AGENT_SESSION_CAPABILITY", "capability-fixture");
          verbMock.mockResolvedValue({
            kind: "ok",
            settled: false,
            state: "starting",
          });
          const finite = summary({
            hostId: supported.hostId,
            wakeOperationId: OPERATION_ID,
          });
          answerRows([
            { ...finite, state: "starting" },
            { ...finite, state: "awake" },
          ]);

          await readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            supported.hostId,
            supported,
            null,
          );

          expect(verbMock).toHaveBeenCalledTimes(1);
          expect(verbMock.mock.calls[0]).not.toContain(true);
        });

        describe("when another press or an unproved POST could own the Awake", () => {
          const OTHER_OPERATION_ID = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
          const queuedB: SandboxSummary = {
            ...queued,
            lastTransitionAt: queued.lastTransitionAt + 1,
            wakeOperationId: OTHER_OPERATION_ID,
            capacityWait: { operationId: OTHER_OPERATION_ID, since: 1 },
          };
          const awakeB: SandboxSummary = {
            ...supported,
            state: "awake",
            lastTransitionAt: queued.lastTransitionAt + 2,
            wakeOperationId: OTHER_OPERATION_ID,
          };
          const awakeA: SandboxSummary = {
            ...awakeB,
            wakeOperationId: OPERATION_ID,
          };

          async function endsWithoutHandoff(
            initial: SandboxSummary,
          ): Promise<void> {
            const error = await rejection(() =>
              readyTaskSandbox(
                taskCloud(TASK_CLOUD_EMAIL),
                initial.hostId,
                initial,
                null,
              ),
            );
            expect(error.message).toContain("couldn't wake the sandbox");
            expect(verbMock).toHaveBeenCalledTimes(1);
            expect(waitMock).not.toHaveBeenCalled();
          }

          it.each([
            { name: "Awake B", rows: [awakeB] },
            { name: "queued B, then Awake B", rows: [queuedB, awakeB] },
          ])(
            "does not hand off $name that appears before the held POST for A answers",
            async ({ rows }) => {
              const post = deferred<SandboxLifecycleVerbFetchResult>();
              verbMock.mockReturnValue(post.promise);
              answerRows(rows);
              // Each poll yields a macrotask, so the timer below can fire
              // between reads instead of the wake spinning ahead of it.
              vi.mocked(sleep).mockImplementation(
                () =>
                  new Promise((resolve) => {
                    globalThis.setTimeout(resolve, 0);
                  }),
              );
              // A regression that never ends the wake fails here, not by spinning.
              const baseRows = listMock.getMockImplementation();
              let reads = 0;
              listMock.mockImplementation(async (...args) => {
                reads += 1;
                if (reads > 50) throw new Error("the wake kept polling");
                return baseRows === undefined
                  ? { kind: "network-error", detail: "unscripted" }
                  : baseRows(...args);
              });
              // The POST answers only after the list has read the rows.
              globalThis.setTimeout(
                () =>
                  post.resolve({
                    kind: "ok",
                    settled: false,
                    state: "starting",
                    wakeOperationId: OPERATION_ID,
                  }),
                0,
              );

              try {
                await endsWithoutHandoff(supported);
              } finally {
                vi.mocked(sleep).mockImplementation(async (ms) => {
                  if (vi.isFakeTimers()) vi.advanceTimersByTime(ms ?? 0);
                });
              }
            },
          );

          it.each([
            {
              name: "a lost POST",
              initial: supported,
              reply: { kind: "network-error", detail: "timeout" },
            },
            {
              name: "a transition conflict",
              initial: supported,
              reply: refusedAnswer({
                status: 409,
                code: SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
              }),
            },
            {
              name: "a stale 202 repeating the prior id",
              initial: { ...supported, wakeOperationId: OPERATION_ID },
              reply: {
                kind: "ok",
                settled: false,
                state: "starting",
                wakeOperationId: OPERATION_ID,
              },
            },
          ] as const)(
            "does not hand off the same queue's Awake on the list alone after $name",
            async ({ initial, reply }) => {
              verbMock.mockResolvedValue(reply);
              answerRows([queued, awakeA]);

              await endsWithoutHandoff(initial);
            },
          );
        });

        describe("a held POST that answers after the list has read", () => {
          const OTHER = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
          const awakeFor = (id: string): SandboxSummary => ({
            ...supported,
            state: "awake",
            wakeOperationId: id,
            lastTransitionAt: queued.lastTransitionAt + 2,
          });
          const cancelledFor = (id: string): SandboxSummary => ({
            ...supported,
            state: "stopped",
            failureCode: "capacity-wait-cancelled",
            wakeOperationId: id,
            lastTransitionAt: queued.lastTransitionAt + 1,
          });

          afterEach(() => {
            verbMock.mockReset();
            listMock.mockReset();
          });
          // The first LIST schedules the reply, so it necessarily predates
          // the proof. A finite fixture also bounds a broken observer.
          function holdPost(before: SandboxSummary, after: SandboxSummary) {
            const held = deferred<SandboxLifecycleVerbFetchResult>();
            const answered = { value: false, scheduled: false };
            verbMock.mockReturnValue(held.promise);
            listMock.mockImplementation(async () => {
              if (listMock.mock.calls.length > 4)
                throw new Error("unexpected extra wake poll");
              if (!answered.scheduled) {
                answered.scheduled = true;
                globalThis.setTimeout(() => {
                  answered.value = true;
                  held.resolve({
                    kind: "ok",
                    settled: false,
                    state: "starting",
                    wakeOperationId: OPERATION_ID,
                  });
                }, 0);
              }
              return {
                kind: "ok",
                response: { sandboxes: [answered.value ? after : before] },
              };
            });
            // Each poll yields a macrotask, so the reply can land between reads.
            vi.mocked(sleep).mockImplementation(
              () =>
                new Promise((resolve) => {
                  globalThis.setTimeout(resolve, 0);
                }),
            );
            return () => {
              vi.mocked(sleep).mockImplementation(async (ms) => {
                if (vi.isFakeTimers()) vi.advanceTimersByTime(ms ?? 0);
              });
            };
          }

          async function ready() {
            return readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              supported.hostId,
              supported,
              null,
            );
          }

          it("hands off only after a fresh read of A's Awake follows the reply", async () => {
            const restore = holdPost(
              awakeFor(OPERATION_ID),
              awakeFor(OPERATION_ID),
            );
            try {
              await ready();
            } finally {
              restore();
            }
            expect(verbMock).toHaveBeenCalledTimes(1);
            expect(waitMock).toHaveBeenCalledTimes(1);
            expect(listMock).toHaveBeenCalledTimes(3);
          });

          it("does not hand off when the read after A's reply shows B's Awake", async () => {
            const restore = holdPost(awakeFor(OPERATION_ID), awakeFor(OTHER));
            try {
              const error = await rejection(ready);
              expect(error.message).toContain("couldn't wake the sandbox");
            } finally {
              restore();
            }
            expect(verbMock).toHaveBeenCalledTimes(1);
            expect(waitMock).not.toHaveBeenCalled();
          });

          it("does not take B's cancellation arriving while A's POST is pending as A's", async () => {
            const restore = holdPost(cancelledFor(OTHER), cancelledFor(OTHER));
            try {
              const error = await rejection(ready);
              expect(error).not.toBeInstanceOf(CommandCancelled);
              expect(error.message).not.toContain("cancel");
            } finally {
              restore();
            }
            expect(verbMock).toHaveBeenCalledTimes(1);
            expect(waitMock).not.toHaveBeenCalled();
          });

          it("fails a supported active row that carries no operation id and no queue", async () => {
            const unnamed: SandboxSummary = {
              ...supported,
              state: "starting",
              lastTransitionAt: queued.lastTransitionAt + 1,
            };
            const restore = holdPost(unnamed, unnamed);
            try {
              const error = await rejection(ready);
              expect(error.message).toContain("couldn't wake the sandbox");
            } finally {
              restore();
            }
            expect(verbMock).toHaveBeenCalledTimes(1);
            expect(waitMock).not.toHaveBeenCalled();
          });
        });

        it("does not take an Awake that lost the operation id it bound", async () => {
          verbMock.mockResolvedValue({
            kind: "ok",
            settled: false,
            state: "starting",
          });
          answerRows([
            queued,
            {
              ...supported,
              state: "awake",
              lastTransitionAt: queued.lastTransitionAt + 1,
            },
          ]);

          const error = await rejection(() =>
            readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              supported.hostId,
              supported,
              null,
            ),
          );

          expect(error.message).toContain("couldn't wake the sandbox");
          expect(waitMock).not.toHaveBeenCalled();
        });

        it("stops waiting after the advertised allowance for an active row that never shows a queue, with one verb", async () => {
          vi.useFakeTimers();
          const startedAt = Date.now();
          const ALLOWANCE_MS = 2_738_948;
          const initial = { ...supported, wakeBudgetMs: ALLOWANCE_MS };
          const active: SandboxSummary = {
            ...initial,
            state: "starting",
            wakeOperationId: OPERATION_ID,
            lastTransitionAt: initial.lastTransitionAt + 1,
          };
          verbMock.mockResolvedValue({
            kind: "ok",
            settled: false,
            state: "starting",
            wakeOperationId: OPERATION_ID,
          });
          // An Awake after the allowance ends a regression that keeps renewing.
          answerRows([
            ...Array.from(
              { length: Math.ceil(ALLOWANCE_MS / 2_000) + 20 },
              () => active,
            ),
            {
              ...active,
              state: "awake",
              lastTransitionAt: active.lastTransitionAt + 1,
            },
          ]);

          const error = await rejection(() =>
            readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              initial.hostId,
              initial,
              null,
            ),
          );

          // The wait lasted the row's own allowance: not less, and not a
          // longer budget (one more poll at most).
          const waited = Date.now() - startedAt;
          expect(waited).toBeGreaterThanOrEqual(ALLOWANCE_MS);
          expect(waited).toBeLessThan(ALLOWANCE_MS + 10_000);
          expect(error.message).toContain("stopped waiting");
          expect(verbMock).toHaveBeenCalledTimes(1);
          expect(waitMock).not.toHaveBeenCalled();
        });

        describe("the timeout message", () => {
          const timedOut = {
            kind: "failed",
            detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
          } as const;

          it("points an eligible shell at `traycer sandbox waits`", async () => {
            awakeMock.mockResolvedValueOnce(timedOut);

            const error = await rejection(() =>
              readyTaskSandbox(
                taskCloud(TASK_CLOUD_EMAIL),
                supported.hostId,
                supported,
                null,
              ),
            );

            expect(error.message).toContain("traycer sandbox waits");
          });

          it.each(["TRAYCER_AGENT_ID", "TRAYCER_EPIC_ID"])(
            "does not recommend sandbox waits inside an agent session (%s set)",
            async (variable) => {
              vi.stubEnv(variable, "agent-or-task-1");
              awakeMock.mockResolvedValueOnce(timedOut);

              const error = await rejection(() =>
                readyTaskSandbox(
                  taskCloud(TASK_CLOUD_EMAIL),
                  supported.hostId,
                  supported,
                  null,
                ),
              );

              expect(error.message).toContain("stopped waiting");
              expect(error.message).not.toContain("sandbox waits");
            },
          );
        });

        it("omits the opt-in against a server without capacity waiting", async () => {
          const old = summary({ state: "stopped", hostId: "host-sbx-1" });
          verbMock.mockResolvedValue({
            kind: "ok",
            settled: false,
            state: "starting",
          });
          answerRows([
            { ...old, state: "starting" },
            { ...old, state: "awake" },
          ]);

          const messages = await messagesOf(() =>
            readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              old.hostId,
              old,
              null,
            ),
          );

          expect(verbMock.mock.calls[0]).not.toContain(true);
          expect(messages.join("\n")).not.toContain("Waiting for capacity");
        });

        it.each([
          { enrichment: "with the operation", withOperation: true },
          { enrichment: "without the operation", withOperation: false },
        ])(
          "ends a terminal cancellation $enrichment on its own message, not as Ctrl-C, ignoring an older marker at rest",
          async ({ withOperation }) => {
            const MARKER = "capacity-wait-cancelled";
            const at = supported.lastTransitionAt;
            const OLDER_OPERATION_ID = "9d7e1c2a-3b4f-4a5d-8e6f-1a2b3c4d5e6f";
            const cancelledRest = (
              transitionAt: number,
              id: string,
            ): SandboxSummary => ({
              ...supported,
              state: "stopped",
              failureCode: MARKER,
              lastTransitionAt: transitionAt,
              wakeOperationId: id,
              operation: withOperation
                ? {
                    at: transitionAt,
                    fromState: "stopped",
                    state: "stopped",
                    cause: "wake",
                    outcomeCause: "failure",
                    outcomeDetail: MARKER,
                    actor: null,
                    gesture: null,
                  }
                : null,
            });
            // An earlier cancellation already rests on the row before this
            // press, so its marker alone must not end this wait.
            const earlier = cancelledRest(at, OLDER_OPERATION_ID);
            verbMock.mockResolvedValue({
              kind: "ok",
              settled: false,
              state: "starting",
              wakeOperationId: OPERATION_ID,
            });
            answerRows([
              earlier,
              { ...queued, lastTransitionAt: at + 1, failureCode: null },
              cancelledRest(at + 2, OPERATION_ID),
              // A regression that keeps polling past the rest ends awake
              // here, so the test fails instead of hanging.
              { ...supported, state: "awake", lastTransitionAt: at + 3 },
            ]);

            const error = await rejection(() =>
              readyTaskSandbox(
                taskCloud(TASK_CLOUD_EMAIL),
                supported.hostId,
                earlier,
                null,
              ),
            );

            expect(error).not.toBeInstanceOf(CommandCancelled);
            expect(error.message).toContain("cancel");
            expect(error.message).not.toContain(MARKER);
            // The earlier marker, the queue and the newer cancellation were
            // read in turn; the Awake that would follow was never reached.
            expect(listMock).toHaveBeenCalledTimes(3);
            expect(verbMock).toHaveBeenCalledTimes(1);
            expect(
              stderrMock.mock.calls.map(([x]) => x).join(""),
            ).not.toContain("Stopped waiting");
          },
        );
      });

      it("reports nothing for a sandbox that is already awake", async () => {
        // The legacy wake is reconfirmed after the host wait: one more read.
        listMock.mockResolvedValue({
          kind: "ok",
          response: {
            sandboxes: [summary({ state: "awake", hostId: "host-sbx-1" })],
          },
        });
        const messages = await messagesOf(() =>
          readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            "host-sbx-1",
            summary({ state: "awake", hostId: "host-sbx-1" }),
            null,
          ),
        );
        expect(messages).toEqual([]);
      });
    });
  });

  describe("reconfirming the wake after the host connects", () => {
    const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
    const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
    const ready = (overrides: Partial<SandboxSummary>): SandboxSummary =>
      summary({
        state: "awake",
        hostId: "host-sbx-1",
        capacityWaitSupported: true,
        wakeOperationId: OPERATION_A,
        guestConfigured: true,
        ...overrides,
      });

    /**
     * The accepted row is A's Awake. The list answers `after` only once the
     * connection wait has run, so only a read after it can see it.
     */
    function afterWait(
      after:
        | SandboxSummary[]
        | { readonly kind: "unauthorized"; readonly status: 401 },
    ) {
      let waited = false;
      waitMock.mockImplementation(async () => {
        waited = true;
        return CONNECTABLE;
      });
      listMock.mockImplementation(async () => {
        if (!waited) throw new Error("the list was read before the wait");
        return Array.isArray(after)
          ? { kind: "ok", response: { sandboxes: after } }
          : after;
      });
    }

    const run = () =>
      readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        ready({}),
        null,
      );

    it("returns after one fresh read that still shows A's Awake, with no verb", async () => {
      afterWait([ready({})]);

      expect(await run()).toMatchObject(CONNECTABLE);
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(verbMock).not.toHaveBeenCalled();
    });

    /** `waitForTaskHost` stays open until the test releases it. */
    function holdWait(
      rows: () => SandboxSummary[],
    ): PromiseWithResolvers<typeof CONNECTABLE> {
      const held = Promise.withResolvers<typeof CONNECTABLE>();
      waitMock.mockReturnValue(held.promise);
      listMock.mockImplementation(async () => ({
        kind: "ok",
        response: { sandboxes: rows() },
      }));
      return held;
    }

    /** Lets everything already queued run, up to a bound, until `done`. */
    async function flushUntil(done: () => boolean): Promise<void> {
      for (let turns = 0; !done(); turns += 1) {
        if (turns > 100) throw new Error("the wait was never reached");
        await Promise.resolve();
      }
    }

    it("reads the list only after the host wait ends, and returns A when the row is still A's", async () => {
      let current: SandboxSummary[] = [ready({})];
      const held = holdWait(() => current);

      const result = run();
      await flushUntil(() => waitMock.mock.calls.length === 1);
      // While the wait is open, nothing has reconfirmed the row.
      expect(listMock).not.toHaveBeenCalled();
      current = [ready({ lastTransitionAt: ready({}).lastTransitionAt + 1 })];
      held.resolve(CONNECTABLE);

      expect(await result).toMatchObject(CONNECTABLE);
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(verbMock).not.toHaveBeenCalled();
    });

    it("rejects, having read nothing while the host wait was open, when B has taken the host by the time it ends", async () => {
      let current: SandboxSummary[] = [ready({})];
      const held = holdWait(() => current);

      const result = rejection(run);
      await flushUntil(() => waitMock.mock.calls.length === 1);
      expect(listMock).not.toHaveBeenCalled();
      current = [ready({ wakeOperationId: OPERATION_B })];
      held.resolve(CONNECTABLE);

      await result;
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(verbMock).not.toHaveBeenCalled();
    });

    it("hands back a final check that holds for A and fails once B has taken the host", async () => {
      afterWait([ready({})]);
      const placement = await run();
      const confirm = placement.confirmSandboxWake;
      if (confirm === undefined)
        throw new Error("an identified wake must hand back a final check");
      listMock.mockClear();

      listMock.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [ready({})] },
      });
      await expect(confirm(null)).resolves.toBeUndefined();

      listMock.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [ready({ wakeOperationId: OPERATION_B })],
        },
      });
      await expect(confirm(null)).rejects.toBeInstanceOf(CliError);
      expect(verbMock).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: "B's Awake took the host while the wait ran",
        rows: [ready({ wakeOperationId: OPERATION_B })],
      },
      {
        name: "the wake id was lost",
        rows: [ready({ wakeOperationId: undefined })],
      },
      {
        name: "the guest is explicitly not configured",
        rows: [ready({ guestConfigured: false })],
      },
      {
        name: "the sandbox is frozen",
        rows: [ready({ frozen: true })],
      },
      {
        name: "the wake was cancelled back to rest",
        rows: [
          ready({
            state: "stopped",
            failureCode: "capacity-wait-cancelled",
            lastTransitionAt: 1_791_000_020_000,
          }),
        ],
      },
      {
        name: "another sandbox now holds the host",
        rows: [ready({ id: "sbx_other" })],
      },
      { name: "the host is no longer listed", rows: [] },
      {
        name: "only another host is listed",
        rows: [ready({ hostId: "host-other" })],
      },
    ])("does not return success when $name", async ({ rows }) => {
      afterWait(rows);

      await rejection(run);

      expect(verbMock).not.toHaveBeenCalled();
    });

    it("ends as a sign-in loss when the reconfirming read is unauthorized", async () => {
      afterWait({ kind: "unauthorized", status: 401 });

      const error = await rejection(run);

      expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
      expect(verbMock).not.toHaveBeenCalled();
    });

    describe("an older server's unmarked Awake", () => {
      const bare = (overrides: Partial<SandboxSummary>): SandboxSummary =>
        summary({
          state: "awake",
          hostId: "host-sbx-1",
          guestConfigured: null,
          ...overrides,
        });
      const runBare = () =>
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          "host-sbx-1",
          bare({}),
          null,
        );

      it("is reconfirmed after the host wait and returns with a final check, with an unknown guest still ready", async () => {
        afterWait([bare({})]);

        const placement = await runBare();

        expect(placement).toMatchObject(CONNECTABLE);
        expect(placement.confirmSandboxWake).toBeDefined();
        expect(listMock).toHaveBeenCalledTimes(1);
        expect(verbMock).not.toHaveBeenCalled();
      });

      it("is blocked once a replacement named B shows in the read after the host wait", async () => {
        afterWait([bare({ wakeOperationId: OPERATION_B })]);

        await rejection(runBare);

        expect(listMock).toHaveBeenCalledTimes(1);
        expect(verbMock).not.toHaveBeenCalled();
      });

      it("has a final check that holds for the matching bare row and fails for named B", async () => {
        afterWait([bare({})]);
        const placement = await runBare();
        const confirm = placement.confirmSandboxWake;
        if (confirm === undefined)
          throw new Error("a legacy wake must hand back a final check");

        listMock.mockResolvedValue({
          kind: "ok",
          response: { sandboxes: [bare({})] },
        });
        await expect(confirm(null)).resolves.toBeUndefined();

        listMock.mockResolvedValue({
          kind: "ok",
          response: { sandboxes: [bare({ wakeOperationId: OPERATION_B })] },
        });
        await expect(confirm(null)).rejects.toBeInstanceOf(CliError);
        expect(verbMock).not.toHaveBeenCalled();
      });
    });
  });

  it("does not send a wake verb for an already awake sandbox", async () => {
    const accepted = summary({ state: "awake", hostId: "host-sbx-1" });
    listMock.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [accepted] },
    });
    expect(
      await readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "host-sbx-1",
        accepted,
        SANDBOX_SELECTION,
      ),
    ).toMatchObject(CONNECTABLE);
    // The reconfirming read after the host wait.
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(verbMock).not.toHaveBeenCalled();
    expect(catalogueMock).not.toHaveBeenCalled();
    expect(modelsMock).not.toHaveBeenCalled();
    expect(waitMock).toHaveBeenCalledWith(expect.anything(), "host-sbx-1");
  });

  it("resumes after a lost wake reply and failed poll without waking twice or reading the catalogue", async () => {
    const accepted = summary({
      id: "sbx_1",
      state: "suspended",
      hostId: "host-sbx-1",
    });
    verbMock.mockResolvedValue({ kind: "network-error", detail: "timeout" });
    listMock
      .mockResolvedValueOnce({ kind: "network-error", detail: "timeout" })
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [summary({ state: "resuming" })] },
      })
      .mockResolvedValue({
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
    ).toMatchObject(CONNECTABLE);
    expect(catalogueMock).not.toHaveBeenCalled();
    expect(modelsMock).not.toHaveBeenCalled();
    expect(verbMock).toHaveBeenCalledTimes(1);
    expect(verbMock.mock.calls[0][3]).toBe("sbx_1");
    expect(verbMock.mock.calls[0][4]).toBe("resume");
    expect(waitMock).toHaveBeenCalledWith(expect.anything(), "host-sbx-1");
  });

  it.each([
    [
      "stopped",
      "start:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Try again in a few minutes.",
    ],
    [
      "stopped",
      "start:provider-timeout",
      "couldn't wake the sandbox (start:provider-timeout).",
    ],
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
