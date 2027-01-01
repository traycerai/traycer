/**
 * Sandbox plan quote, create retry key, and wake for `task create --sandbox`.
 * Catalogue, create, list and verb calls are faked; no live IAP or control plane.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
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
  sandboxSummarySchema,
} from "@traycer/protocol/host/sandbox-control";
import { SANDBOX_MAC_ROW_WIRE } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-macos-routes";
import {
  BOOKED_MAC_ROW,
  BOOKING_LIST,
  PENDING_BOOKING,
  TERM_OFFER,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import {
  createSandboxViaHttp,
  ensureSandboxAwake,
  fetchSandboxCatalogueViaHttp,
  fetchTraycerModelsViaHttp,
  listSandboxesViaHttpWithSignal,
  runSandboxVerbViaHttpWithSignal,
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  SANDBOX_WAKE_TIMEOUT_DETAIL,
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
import { unreachableTaskHost, waitForTaskHost } from "../task-placement";
import {
  createTaskSandbox,
  readTaskSandboxes,
  planTaskSandbox,
  readyTaskSandbox,
  TaskSandboxCreatedRefusal,
  TaskSandboxNeedsFreshKeyError,
} from "../task-sandbox";
import {
  hostRow,
  recordingOutput,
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
    output: recordingOutput(),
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

    await planTaskSandbox(cloud, "acme", SANDBOX_SELECTION, recordingOutput());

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
      planTaskSandbox(cloud, "acme", SANDBOX_SELECTION, recordingOutput()),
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
      recordingOutput(),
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

  it("keeps the automatic default on Linux beside a Mac catalogue entry", async () => {
    const [linux] = catalogue().providers;
    if (linux === undefined) throw new Error("expected a Linux provider");
    catalogueMock.mockResolvedValue({
      kind: "ok",
      catalogue: {
        providers: [
          { ...linux, provider: "daytona-mac", os: ["macos"] },
          linux,
        ],
      },
    });

    const plan = await planTaskSandbox(
      taskCloud(TASK_CLOUD_EMAIL),
      null,
      SANDBOX_SELECTION,
      recordingOutput(),
    );

    expect(plan.shape.os).toBe("linux");
    expect(createMock).not.toHaveBeenCalled();
  });

  it("bills a team slug the person belongs to", async () => {
    const plan = await planTaskSandbox(
      taskCloud(TASK_CLOUD_EMAIL),
      "acme",
      SANDBOX_SELECTION,
      recordingOutput(),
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
      planTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        "other",
        SANDBOX_SELECTION,
        recordingOutput(),
      ),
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
      planTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        null,
        {
          harnessId: "traycer",
          model: "some-model",
        },
        recordingOutput(),
      ),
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

  it("reads an accepted Mac row without asking for another sandbox", async () => {
    const mac = sandboxSummarySchema.parse(SANDBOX_MAC_ROW_WIRE);
    createMock.mockResolvedValue(createOk(mac));

    expect(
      await createTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        PLAN,
        "task-1",
        ctx(),
      ),
    ).toEqual(mac);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0][3].os).toBe("linux");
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
    ).resolves.toEqual(CONNECTABLE);
    expect(verbMock).toHaveBeenCalledTimes(1);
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
    verbMock.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "resuming",
    });
    // Each mocked sleep moves the clock by one poll interval, so the queue
    // stays healthy and answers until an hour has passed.
    listMock.mockImplementation(async () => ({
      kind: "ok",
      response: {
        sandboxes: [
          Date.now() - start <= 60 * 60_000
            ? queued
            : summary({
                state: "awake",
                wakeOperationId: queued.wakeOperationId,
                lastTransitionAt: queued.lastTransitionAt + 1,
              }),
        ],
      },
    }));

    await readyTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), row.hostId, row, null);

    const proxies = listMock.mock.calls.map(([, , proxy]) => proxy);
    expect(verbMock.mock.calls[0][2]).toBe("proxy-old");
    expect(proxies[0]).toBe("proxy-old");
    expect(proxies.at(-1)).toBe("proxy-new");
    expect(new Set(proxies)).toEqual(new Set(["proxy-old", "proxy-new"]));
  });

  describe("a wake answered awake", () => {
    const asleep = summary({ state: "suspended" });
    const answeredAt = asleep.lastTransitionAt + 1;

    function awakeAnswer(
      guestConfigured: boolean | null,
    ): SandboxLifecycleVerbFetchResult {
      const wakeOperationId = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
      return {
        kind: "ok",
        settled: true,
        state: "awake",
        wakeOperationId,
        sandbox: summary({
          state: "awake",
          guestConfigured,
          wakeOperationId,
          lastTransitionAt: answeredAt,
        }),
      };
    }

    function answerAwake(guestConfigured: boolean | null): void {
      verbMock.mockResolvedValue(awakeAnswer(guestConfigured));
    }

    function listRow(row: SandboxSummary): void {
      listMock.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [row] },
      });
    }

    function ready() {
      return readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        asleep.hostId,
        asleep,
        null,
      );
    }

    it("ends the wait on the answer and reads the list only to check the host", async () => {
      answerAwake(true);
      listRow(
        summary({
          state: "awake",
          guestConfigured: true,
          lastTransitionAt: answeredAt,
        }),
      );

      await expect(ready()).resolves.toEqual(CONNECTABLE);
      expect(verbMock).toHaveBeenCalledTimes(1);
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(listMock.mock.calls[0]?.[4]).toBe("cli-task:user-action");
      expect(waitMock).toHaveBeenCalledBefore(listMock);
    });

    it("ends the pause still running when the answer arrives during a capacity wait", async () => {
      const row = summary({
        state: "suspended",
        capacityWaitSupported: true,
      });
      const pauseEntered = Promise.withResolvers<AbortSignal | undefined>();
      vi.mocked(sleep).mockImplementationOnce(
        (_ms, _value, options) =>
          new Promise((_resolve, reject) => {
            const signal = options?.signal;
            signal?.addEventListener("abort", () => reject(signal.reason));
            pauseEntered.resolve(signal);
          }),
      );
      const reply = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      verbMock.mockReturnValue(reply.promise);
      listRow(
        summary({
          state: "awake",
          guestConfigured: true,
          lastTransitionAt: answeredAt,
        }),
      );

      const pending = readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        row.hostId,
        row,
        null,
      );
      const signal = await pauseEntered.promise;
      expect(signal?.aborted).toBe(false);
      reply.resolve(awakeAnswer(true));

      await expect(pending).resolves.toEqual(CONNECTABLE);
      expect(signal?.aborted).toBe(true);
    });

    it("keeps a later list row read while the answer was under way", async () => {
      const row = summary({
        state: "suspended",
        capacityWaitSupported: true,
      });
      const laterAt = answeredAt + 1;
      const secondPauseEntered = Promise.withResolvers<void>();
      vi.mocked(sleep)
        .mockImplementationOnce(async () => undefined)
        .mockImplementationOnce(
          (_ms, _value, options) =>
            new Promise((_resolve, reject) => {
              const signal = options?.signal;
              signal?.addEventListener("abort", () => reject(signal.reason));
              secondPauseEntered.resolve();
            }),
        );
      const reply = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      verbMock.mockReturnValue(reply.promise);
      listMock
        .mockResolvedValueOnce({
          kind: "ok",
          response: {
            sandboxes: [
              summary({ state: "resuming", lastTransitionAt: laterAt }),
            ],
          },
        })
        .mockResolvedValue({
          kind: "ok",
          response: {
            sandboxes: [
              summary({
                state: "awake",
                guestConfigured: true,
                lastTransitionAt: answeredAt,
              }),
            ],
          },
        });

      const pending = readyTaskSandbox(
        taskCloud(TASK_CLOUD_EMAIL),
        row.hostId,
        row,
        null,
      );
      const refused = rejection(() => pending);
      await secondPauseEntered.promise;
      reply.resolve(awakeAnswer(true));

      expect((await refused).code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
      expect(listMock).toHaveBeenCalledTimes(2);
    });

    it("remembers the setup report the answer carried", async () => {
      answerAwake(true);
      listRow(
        summary({
          state: "awake",
          guestConfigured: null,
          lastTransitionAt: answeredAt,
        }),
      );

      const error = await rejection(ready);
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
      expect(listMock).toHaveBeenCalledTimes(1);
    });

    it("refuses a later list row that is older than the answered one", async () => {
      answerAwake(null);
      listRow(summary({ state: "awake" }));

      const error = await rejection(ready);
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
      expect(listMock).toHaveBeenCalledTimes(1);
    });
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

    it("returns only after the same pair is awake, unfrozen, and at a non-regressing transition", async () => {
      const initial = summary({ state: "resuming", guestConfigured: false });
      const fresh = {
        ...initial,
        state: "awake" as const,
        guestConfigured: true,
        lastTransitionAt: initial.lastTransitionAt + 1,
      };
      answerRows([fresh, fresh]);

      await expect(
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          initial.hostId,
          initial,
          null,
        ),
      ).resolves.toEqual(CONNECTABLE);

      expect(listMock).toHaveBeenCalledTimes(2);
      expect(listMock.mock.invocationCallOrder[0]).toBeLessThan(
        waitMock.mock.invocationCallOrder[0],
      );
      expect(waitMock.mock.invocationCallOrder[0]).toBeLessThan(
        listMock.mock.invocationCallOrder[1],
      );
    });

    it("keeps the host timeout without rereading the last failed heartbeat", async () => {
      const initial = summary({ state: "awake", guestConfigured: false });
      answerRows([initial]);
      const timeout = unreachableTaskHost();
      waitMock.mockRejectedValueOnce(timeout);

      await expect(
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          initial.hostId,
          initial,
          null,
        ),
      ).rejects.toBe(timeout);
      expect(waitMock).toHaveBeenCalledTimes(1);
      expect(listMock).not.toHaveBeenCalled();
    });

    it.each(["failed", "destroying", "destroyed"] as const)(
      "requires a fresh create key when the connected sandbox is now %s",
      async (state) => {
        const initial = summary({ state: "awake", guestConfigured: true });
        answerRows([
          {
            ...initial,
            state,
            frozen: state !== "failed",
            guestConfigured: state === "failed" ? false : null,
            failureCode: state === "failed" ? "create:boot-failed" : null,
            lastTransitionAt:
              initial.lastTransitionAt + (state === "failed" ? 0 : 1),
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
        expect(waitMock).toHaveBeenCalledBefore(listMock);
        expect(error).toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
        expect(error.message).toContain(
          state === "failed"
            ? "the sandbox failed (create:boot-failed)."
            : "the sandbox is no longer available.",
        );
      },
    );

    it.each(["replaced", "wrong host", "regressed"])(
      "keeps the create key for a %s terminal row after connecting",
      async (reason) => {
        const initial = summary({ state: "resuming", guestConfigured: true });
        const awake = {
          ...initial,
          state: "awake" as const,
          lastTransitionAt: initial.lastTransitionAt + 2,
        };
        answerRows([
          awake,
          {
            ...awake,
            state: "destroyed",
            id: reason === "replaced" ? "replacement" : awake.id,
            hostId: reason === "wrong host" ? "different-host" : awake.hostId,
            lastTransitionAt:
              reason === "regressed"
                ? awake.lastTransitionAt - 1
                : awake.lastTransitionAt,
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
        expect(waitMock).toHaveBeenCalledTimes(1);
        expect(listMock).toHaveBeenCalledTimes(2);
        expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
        expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
      },
    );

    it("rejects a final row whose transition regresses behind polled evidence", async () => {
      const initial = summary({ state: "resuming", guestConfigured: false });
      const observed = {
        ...initial,
        state: "awake" as const,
        guestConfigured: true,
        lastTransitionAt: initial.lastTransitionAt + 2,
      };
      const regressed = {
        ...observed,
        lastTransitionAt: observed.lastTransitionAt - 1,
      };
      answerRows([observed, regressed]);

      const error = await rejection(() =>
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          initial.hostId,
          initial,
          null,
        ),
      );

      expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
      expect(listMock).toHaveBeenCalledTimes(2);
    });

    it.each([
      { name: "frozen", change: { frozen: true } },
      { name: "suspended", change: { state: "suspended" as const } },
      { name: "replaced", change: { id: "replacement" } },
      { name: "on another host", change: { hostId: "different-host" } },
    ])(
      "rejects a formerly configured row that is now $name",
      async ({ change }) => {
        const initial = summary({ state: "awake", guestConfigured: true });
        answerRows([{ ...initial, ...change }]);

        const error = await rejection(() =>
          readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            initial.hostId,
            initial,
            null,
          ),
        );
        expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
        expect(waitMock).toHaveBeenCalledBefore(listMock);
      },
    );

    it("rejects an accepted sandbox from a different host before dialing", async () => {
      const initial = summary({ state: "awake" });
      const error = await rejection(() =>
        readyTaskSandbox(
          taskCloud(TASK_CLOUD_EMAIL),
          "different-host",
          initial,
          null,
        ),
      );
      expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
      expect(waitMock).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      "rejects a missing report after the guest reported %s",
      async (reported) => {
        const initial = summary({ state: "awake", guestConfigured: reported });
        answerRows([{ ...initial, guestConfigured: null }]);
        const error = await rejection(() =>
          readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            initial.hostId,
            initial,
            null,
          ),
        );
        expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
      },
    );

    it.each([true, null])(
      "keeps a current setup failure after earlier %s evidence",
      async (earlier) => {
        const initial = summary({ state: "resuming", guestConfigured: false });
        const observed = {
          ...initial,
          state: "awake" as const,
          guestConfigured: earlier,
          lastTransitionAt: initial.lastTransitionAt + 1,
        };
        const current = {
          ...observed,
          guestConfigured: false,
          lastTransitionAt: observed.lastTransitionAt + 1,
        };
        answerRows([observed, current]);

        await expect(
          readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            initial.hostId,
            initial,
            null,
          ),
        ).rejects.toThrow("sandbox setup didn't finish");
      },
    );

    it.each([false, true])(
      "remembers setup reported as %s during polling",
      async (reported) => {
        const initial = summary({ state: "resuming", guestConfigured: null });
        const observed = { ...initial, guestConfigured: reported };
        const awake = {
          ...initial,
          state: "awake" as const,
          lastTransitionAt: initial.lastTransitionAt + 1,
        };
        answerRows([observed, awake, awake]);

        const error = await rejection(() =>
          readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            initial.hostId,
            initial,
            null,
          ),
        );
        expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
        expect(listMock).toHaveBeenCalledTimes(3);
      },
    );

    it.each([
      { before: null, after: null },
      { before: false, after: true },
    ])(
      "allows a fresh same-pair setup report from $before to $after",
      async ({ before, after }) => {
        const initial = summary({ state: "awake", guestConfigured: before });
        answerRows([{ ...initial, guestConfigured: after }]);
        await expect(
          readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            initial.hostId,
            initial,
            null,
          ),
        ).resolves.toEqual(CONNECTABLE);
        expect(listMock).toHaveBeenCalledTimes(1);
        expect(waitMock).toHaveBeenCalledBefore(listMock);
      },
    );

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
        ).toEqual(CONNECTABLE);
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
      ).resolves.toEqual(CONNECTABLE);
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
        const before = listenerCounts();
        answerRows([summary({ state: "awake" })]);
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
            `Waiting for room. To cancel, run traycer sandbox cancel-wake ${supported.id} ${OPERATION_ID}`,
          );
        });

        it("sends no second wake once the request's own cutoff passed, even when a refused bearer is refreshed after it", async () => {
          vi.useFakeTimers();
          const start = Date.now();
          const refreshedAfterMs = SANDBOX_VERB_FETCH_TIMEOUT_MS + 1_000;
          verbMock
            .mockResolvedValueOnce({ kind: "unauthorized", status: 401 })
            .mockResolvedValue({
              kind: "ok",
              settled: false,
              state: "starting",
            });
          listMock.mockImplementation(async () => ({
            kind: "ok",
            response: {
              sandboxes: [
                Date.now() - start <= refreshedAfterMs + 4_000
                  ? queued
                  : {
                      ...supported,
                      state: "awake",
                      wakeOperationId: OPERATION_ID,
                      lastTransitionAt: queued.lastTransitionAt + 1,
                    },
              ],
            },
          }));
          // As the task sender does: one resend after a refused bearer is
          // refreshed, only while the request's signal is live.
          const cloud = taskCloudWithState(
            TASK_CLOUD_EMAIL,
            () => "tok",
            async () => "valid",
            () => undefined,
            async (request) => {
              const first = await request.send("tok");
              if (!request.isUnauthorized(first)) return first;
              await new Promise((resolve) =>
                setTimeout(resolve, refreshedAfterMs),
              );
              request.signal?.throwIfAborted();
              return request.send("tok-refreshed");
            },
          );

          await expect(
            readyTaskSandbox(cloud, supported.hostId, supported, null),
          ).resolves.toEqual(CONNECTABLE);
          expect(Date.now() - start).toBeGreaterThan(refreshedAfterMs);
          expect(verbMock).toHaveBeenCalledTimes(1);
        });

        it("does not opt in from an agent session that holds only the session capability, since it cannot run cancel-wake", async () => {
          vi.stubEnv("TRAYCER_AGENT_SESSION_CAPABILITY", "capability-fixture");
          verbMock.mockResolvedValue({
            kind: "ok",
            settled: false,
            state: "starting",
          });
          answerRows([queued, { ...queued, state: "awake" }]);

          await readyTaskSandbox(
            taskCloud(TASK_CLOUD_EMAIL),
            supported.hostId,
            supported,
            null,
          );

          expect(verbMock).toHaveBeenCalledTimes(1);
          expect(verbMock.mock.calls[0]).not.toContain(true);
        });

        describe("when another operation replaced the sandbox wake", () => {
          const REPLACED = {
            kind: "failed",
            detail: "another operation replaced the sandbox wake",
          } as const;
          const configuredAwake = {
            ...supported,
            state: "awake" as const,
            guestConfigured: true,
            lastTransitionAt: supported.lastTransitionAt + 1,
          };

          it("reads the list once more and goes on to the host when the same sandbox is awake and configured", async () => {
            awakeMock.mockResolvedValueOnce(REPLACED);
            answerRows([configuredAwake]);

            const host = await readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              supported.hostId,
              supported,
              null,
            );

            expect(listMock).toHaveBeenCalledTimes(2);
            expect(awakeMock).toHaveBeenCalledTimes(1);
            expect(verbMock).not.toHaveBeenCalled();
            expect(waitMock).toHaveBeenCalledTimes(1);
            expect(waitMock.mock.calls[0][1]).toBe(supported.hostId);
            expect(host).toEqual(CONNECTABLE);
          });

          it.each([
            { name: "still starting", state: "starting" as const },
            { name: "resting", state: "stopped" as const },
          ])(
            "reports a failed wake if the same sandbox is $name on the next read",
            async ({ state }) => {
              awakeMock.mockResolvedValueOnce(REPLACED);
              answerRows([{ ...configuredAwake, state }]);

              const error = await rejection(() =>
                readyTaskSandbox(
                  taskCloud(TASK_CLOUD_EMAIL),
                  supported.hostId,
                  supported,
                  null,
                ),
              );

              expect(error.message).toContain("couldn't wake the sandbox.");
              expect(listMock).toHaveBeenCalledTimes(1);
              expect(awakeMock).toHaveBeenCalledTimes(1);
              expect(verbMock).not.toHaveBeenCalled();
              expect(waitMock).not.toHaveBeenCalled();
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
          expect(messages.join("\n")).not.toContain("Waiting for room");
        });

        it("points a person at the queued-waits listing when the wake times out", async () => {
          answerRows([supported]);
          awakeMock.mockResolvedValueOnce({
            kind: "failed",
            detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
          });

          const error = await rejection(() =>
            readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              supported.hostId,
              supported,
              null,
            ),
          );

          expect(error.message).toContain("stopped waiting for the sandbox.");
          expect(error.message).toContain("traycer sandbox waits");
        });

        it("gives an agent session, which cannot run cancel-wake, only the plain timeout line", async () => {
          vi.stubEnv("TRAYCER_AGENT_SESSION_CAPABILITY", "capability-fixture");
          answerRows([supported]);
          awakeMock.mockResolvedValueOnce({
            kind: "failed",
            detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
          });

          const error = await rejection(() =>
            readyTaskSandbox(
              taskCloud(TASK_CLOUD_EMAIL),
              supported.hostId,
              supported,
              null,
            ),
          );

          expect(error.message).toContain("stopped waiting for the sandbox.");
          expect(error.message).not.toContain("traycer sandbox waits");
          expect(error.message).not.toContain("Check queued");
        });

        it.each([
          { enrichment: "with the operation", withOperation: true },
          { enrichment: "without the operation", withOperation: false },
        ])(
          "ends a terminal cancellation $enrichment on its own message, not as Ctrl-C, ignoring an older marker at rest",
          async ({ withOperation }) => {
            const MARKER = "capacity-wait-cancelled";
            const at = supported.lastTransitionAt;
            const cancelledRest = (transitionAt: number): SandboxSummary => ({
              ...supported,
              state: "stopped",
              failureCode: MARKER,
              lastTransitionAt: transitionAt,
              wakeOperationId: OPERATION_ID,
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
            const earlier = cancelledRest(at);
            verbMock.mockResolvedValue({
              kind: "ok",
              settled: false,
              state: "starting",
            });
            answerRows([
              earlier,
              { ...queued, lastTransitionAt: at + 1, failureCode: null },
              cancelledRest(at + 2),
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
            expect(error.message).toMatch(/the wait for room was cancelled\.$/);
            expect(error.message).not.toContain(MARKER);
            expect(verbMock).toHaveBeenCalledTimes(1);
            // The earlier rest, the queue and the new rest: stopping on the
            // earlier marker would end after the first read.
            expect(listMock).toHaveBeenCalledTimes(3);
            expect(
              stderrMock.mock.calls.map(([x]) => x).join(""),
            ).not.toContain("Stopped waiting");
          },
        );
      });

      it("reports nothing for a sandbox that is already awake", async () => {
        const row = summary({ state: "awake", hostId: "host-sbx-1" });
        answerRows([row]);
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
    ).toEqual(CONNECTABLE);
    expect(verbMock).not.toHaveBeenCalled();
    expect(catalogueMock).not.toHaveBeenCalled();
    expect(modelsMock).not.toHaveBeenCalled();
    expect(waitMock).toHaveBeenCalledWith(expect.anything(), "host-sbx-1");
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(waitMock).toHaveBeenCalledBefore(listMock);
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
    ).toEqual(CONNECTABLE);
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
      false,
      "No room to start this sandbox right now. Its files are safe.",
    ],
    [
      "stopped",
      "start:firecracker-node-slot-unavailable",
      true,
      "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
    ],
    [
      "stopped",
      "start:firecracker-node-unanswered",
      false,
      "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
    ],
    [
      "stopped",
      "start:provider-timeout",
      false,
      "couldn't wake the sandbox (start:provider-timeout).",
    ],
    [
      "suspended",
      "resume:firecracker-node-slot-unavailable",
      false,
      "No room to start this sandbox right now. Its files are safe.",
    ],
    [
      "suspended",
      "resume:firecracker-node-slot-unavailable",
      true,
      "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
    ],
    [
      "suspended",
      "resume:firecracker-node-unanswered",
      false,
      "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
    ],
  ] as const)(
    "reports a typed wake refusal to task-sandbox for a %s sandbox with %s (saving: %s)",
    async (state, failureCode, filesStillSaving, expected) => {
      const accepted = summary({ state, hostId: "host-sbx-1" });
      verbMock.mockResolvedValue({
        kind: "refused",
        status: 502,
        code: "provider_failed",
        reason: null,
        failureCode,
        ...(filesStillSaving ? { filesStillSaving: true as const } : {}),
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

describe("booking shapes", () => {
  /** The real shared reader behind this file's mock, over one served answer. */
  async function serve(status: number, body: unknown) {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const reader = await vi.importActual<
      typeof import("../../../../shared/host-client/sandbox-control")
    >("../../../../shared/host-client/sandbox-control");
    return { fetchMock, reader };
  }

  it("reads a booked row from the list", async () => {
    const { reader } = await serve(200, BOOKING_LIST);
    listMock.mockImplementationOnce(reader.listSandboxesViaHttpWithSignal);

    const rows = await readTaskSandboxes(taskCloud(TASK_CLOUD_EMAIL), null);

    expect(rows?.map((row) => row.booking)).toStrictEqual([
      BOOKED_MAC_ROW.booking,
    ]);
  });

  it("plans the same Linux sandbox beside a term offer", async () => {
    const { reader } = await serve(200, {
      ...catalogue(),
      termOffers: [TERM_OFFER],
    });
    catalogueMock.mockImplementationOnce(reader.fetchSandboxCatalogueViaHttp);

    const plan = await planTaskSandbox(
      taskCloud(TASK_CLOUD_EMAIL),
      null,
      SANDBOX_SELECTION,
      recordingOutput(),
    );

    expect(plan.shape.os).toBe("linux");
    expect(createMock).not.toHaveBeenCalled();
  });

  it("reports a pending answer as an unknown outcome, waits on no host and asks once", async () => {
    const { fetchMock, reader } = await serve(202, PENDING_BOOKING);
    createMock.mockImplementationOnce(reader.createSandboxViaHttp);

    const error = await rejection(() =>
      createTaskSandbox(taskCloud(TASK_CLOUD_EMAIL), PLAN, "task-1", ctx()),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(waitMock).not.toHaveBeenCalled();
  });
});
