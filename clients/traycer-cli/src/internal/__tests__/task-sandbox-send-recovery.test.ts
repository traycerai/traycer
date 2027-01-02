import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import type {
  SandboxCatalogue,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import { readTaskCloud } from "../task-placement";
import {
  createTaskSandbox,
  planTaskSandbox,
  readyTaskSandbox,
  TaskSandboxNeedsFreshKeyError,
} from "../task-sandbox";
import type { TaskSandboxPlan } from "../../store/task-create-keys";
import type { CommandContext } from "../../runner/runner";
import { noopLogger } from "../../logger";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { recordingOutput, taskHost } from "./task-cloud-test-support";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const paths = vi.hoisted(() => ({ credentials: "" }));
const USER_ID = "sandbox-send-recovery-user";
const FAMILY = "sandbox-send-recovery-family";
const tokenA = unsignedJwt({ familyId: FAMILY, generation: 1 });
const tokenB = unsignedJwt({ familyId: FAMILY, generation: 2 });
let home = "";

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return {
    ...actual,
    validateAuthTokenIdentityAccessOnly: async () => {
      const fixture = createAuthenticatedUserFixture({});
      return {
        kind: "valid" as const,
        user: { ...fixture, user: { ...fixture.user, id: USER_ID } },
      };
    },
  };
});
vi.mock("../iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "synthetic-iap-token"),
}));
vi.mock("../task-placement", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-placement")>();
  return {
    ...actual,
    waitForTaskHost: vi.fn(async () =>
      taskHost("host-sbx-1", null, { kind: "sandbox" }),
    ),
  };
});
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  return { ...actual, setTimeout: vi.fn(async () => undefined) };
});

async function saveToken(token: string): Promise<void> {
  await writeCredentialsFile(
    paths.credentials,
    {
      token,
      refreshToken: `refresh-${token}`,
      savedAt: "2026-01-01T00:00:00.000Z",
      user: {
        id: USER_ID,
        email: "sandbox@example.test",
        name: "Sandbox Test",
      },
    },
    0,
  );
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "sandbox-send-recovery-"));
  paths.credentials = join(home, "credentials.json");
  await saveToken(tokenA);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  const dir = home;
  home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

function catalogue(): SandboxCatalogue {
  return {
    offeredAgents: ["codex", "traycer"],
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
function summary(state: SandboxSummary["state"]): SandboxSummary {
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
    displayName: "sandbox",
    state,
    frozen: false,
    updating: false,
    failureCode: null,
    idleMinutes: null,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 1,
    lastTransitionAt: 1,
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
function plan(): TaskSandboxPlan {
  return {
    name: "sandbox",
    quote: "Linux, 2 vCPU, 4 GB memory, 20 GB disk",
    shape: {
      os: "linux",
      region: "us-east",
      cpus: 2,
      memoryMb: 4096,
      diskMb: 20480,
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    },
    environmentId: null,
    teamId: null,
  };
}
function context(): CommandContext {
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
async function cloud() {
  return readTaskCloud({
    token: tokenA,
    userId: USER_ID,
    authnBaseUrl: "https://authn.test",
  });
}
function installRecoveryFetch(
  targetPath: string,
  success: (token: string) => Response,
): string[] {
  const sent: string[] = [];
  let replaced = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
      const url = new URL(String(input));
      const bearer = new Headers(init?.headers).get("authorization") ?? "";
      if (url.pathname !== targetPath)
        return Response.json({}, { status: 404 });
      sent.push(bearer);
      if (!replaced) {
        replaced = true;
        await saveToken(tokenB);
        return Response.json({ error: "expired" }, { status: 401 });
      }
      return success(bearer);
    }),
  );
  return sent;
}
const bearerPair = [`Bearer ${tokenA}`, `Bearer ${tokenB}`];

describe("task sandbox request bearer recovery", () => {
  it("retries the catalogue with same-family replacement and ignores the old harness list", async () => {
    const sent = installRecoveryFetch("/api/sandboxes/catalogue", () =>
      Response.json({ ...catalogue(), offeredAgents: ["traycer"] }),
    );
    const result = await planTaskSandbox(
      await cloud(),
      null,
      {
        harnessId: "codex",
        model: "test",
      },
      recordingOutput(),
    );
    expect(result.teamId).toBeNull();
    expect(sent).toEqual(bearerPair);
  });

  it("retries model lookup with same-family replacement", async () => {
    const sent: string[] = [];
    let modelCalls = 0;
    let replaced = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.pathname.endsWith("/catalogue"))
          return Response.json(catalogue());
        if (url.pathname.endsWith("/models")) {
          modelCalls += 1;
          sent.push(bearer);
          if (!replaced) {
            replaced = true;
            await saveToken(tokenB);
            return Response.json({}, { status: 401 });
          }
          return Response.json([{ id: "test-model", provider: "openai" }]);
        }
        return Response.json({}, { status: 404 });
      }),
    );
    await planTaskSandbox(
      await cloud(),
      null,
      {
        harnessId: "traycer",
        model: "traycer:test-model",
      },
      recordingOutput(),
    );
    expect(modelCalls).toBe(2);
    expect(sent).toEqual(bearerPair);
  });

  it("retries create with same-family replacement", async () => {
    const sent = installRecoveryFetch("/api/sandboxes", () =>
      Response.json({
        sandboxId: "sbx_1",
        hostId: "host-sbx-1",
        sandbox: summary("awake"),
      }),
    );
    await createTaskSandbox(await cloud(), plan(), "task-1", context());
    expect(sent).toEqual(bearerPair);
  });

  it("retries initial list with same-family replacement", async () => {
    const sent = installRecoveryFetch("/api/sandboxes", () =>
      Response.json({ sandboxes: [summary("awake")] }),
    );
    await readyTaskSandbox(await cloud(), "host-sbx-1", null, null);
    expect(sent).toEqual([...bearerPair, bearerPair[1]]);
  });

  it("retries wake with same-family replacement", async () => {
    const sent: string[] = [];
    let wakeCalls = 0;
    let replaced = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (
          url.pathname.endsWith("/resume") ||
          url.pathname.endsWith("/start")
        ) {
          wakeCalls += 1;
          sent.push(bearer);
          if (!replaced) {
            replaced = true;
            await saveToken(tokenB);
            return Response.json({}, { status: 401 });
          }
          return Response.json({ sandbox: summary("awake") });
        }
        if (url.pathname === "/api/sandboxes")
          return Response.json({ sandboxes: [summary("awake")] });
        return Response.json({}, { status: 404 });
      }),
    );
    await readyTaskSandbox(
      await cloud(),
      "host-sbx-1",
      summary("suspended"),
      null,
    );
    expect(wakeCalls).toBe(2);
    expect(sent).toEqual(bearerPair);
  });

  it("does not retry a typed team-membership 403", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/catalogue"))
          return Response.json({}, { status: 404 });
        sent.push(new Headers(init?.headers).get("authorization") ?? "");
        return Response.json(
          { code: "team_membership_required" },
          { status: 403 },
        );
      }),
    );
    await expect(
      planTaskSandbox(
        await cloud(),
        null,
        {
          harnessId: "codex",
          model: "test",
        },
        recordingOutput(),
      ),
    ).rejects.toThrow();
    expect(sent).toEqual([`Bearer ${tokenA}`]);
  });

  it.each([401, 403])(
    "reports a final HTTP %d on a readiness poll and stops",
    async (status) => {
      const sent: string[] = [];
      const replace = status === 401;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async (input: RequestInfo | URL, init: RequestInit | undefined) => {
            if (new URL(String(input)).pathname !== "/api/sandboxes")
              return Response.json({}, { status: 404 });
            sent.push(new Headers(init?.headers).get("authorization") ?? "");
            if (replace && sent.length === 1) {
              await saveToken(tokenB);
              return Response.json({}, { status: 401 });
            }
            if (sent.length === (replace ? 2 : 1))
              return Response.json({}, { status });
            return Response.json({ sandboxes: [summary("awake")] });
          },
        ),
      );

      const error = await readyTaskSandbox(
        await cloud(),
        "host-sbx-1",
        summary("creating"),
        null,
      ).catch((failure: unknown) => failure);

      expect(error).toBeInstanceOf(CliError);
      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: expect.stringContaining("traycer login"),
      });
      expect(error).not.toBeInstanceOf(TaskSandboxNeedsFreshKeyError);
      expect(sent).toEqual(replace ? bearerPair : [`Bearer ${tokenA}`]);
    },
  );
});
