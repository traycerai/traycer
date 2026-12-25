/**
 * The saved sandbox size `task create --sandbox` reads before it quotes a
 * price: which item it asks authn for, and what the person is told when that
 * read fails. The catalogue and create calls are faked; authn is a transport.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SANDBOX_DEFAULTS_KEY,
  SANDBOX_DEFAULTS_KIND,
} from "@traycer-clients/shared/sandboxes/sandbox-defaults";
import {
  createSandboxViaHttp,
  fetchSandboxCatalogueViaHttp,
} from "../../../../shared/host-client/sandbox-control";
import { noopLogger } from "../../logger";
import { createOutput, type Output } from "../../runner/output";
import type { CommandContext } from "../../runner/runner";
import type { RuntimeContext } from "../../runner/runtime";
import { writeStderr, writeStdout } from "../../runner/std-write";
import type { TaskCloud } from "../task-placement";
import { createTaskSandbox, planTaskSandbox } from "../task-sandbox";
import {
  recordingOutput,
  SANDBOX_SELECTION,
  sandboxCatalogue,
  summary,
  TASK_CLOUD_EMAIL,
  taskCloud,
} from "./task-cloud-test-support";

vi.mock("../iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "synthetic-iap-token"),
}));
vi.mock("../../runner/std-write", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../runner/std-write")>()),
  writeStdout: vi.fn<(text: string) => void>(),
  writeStderr: vi.fn<(text: string) => void>(),
  flushStdio: vi.fn(async () => undefined),
}));
vi.mock(
  "../../../../shared/host-client/sandbox-control",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../shared/host-client/sandbox-control")
    >()),
    fetchSandboxCatalogueViaHttp: vi.fn(),
    createSandboxViaHttp: vi.fn(),
  }),
);

const UNREAD_LINE =
  "Couldn't read your saved sandbox size. Using the standard size.";

const SAVED_SIZE = {
  kind: SANDBOX_DEFAULTS_KIND,
  key: SANDBOX_DEFAULTS_KEY,
  os: null,
  value: {
    os: "linux",
    cpus: 8,
    memoryMb: 16_384,
    diskMb: 40_960,
    idleMinutes: 30,
    restingMinutes: null,
  },
  revision: 1,
  updatedAt: 1,
  writtenBy: { source: "user", hostId: null, hostName: null },
};

/** Which item kinds authn refuses to answer. */
type Refused = (kind: string) => boolean;

interface Planner {
  readonly cloud: TaskCloud;
  /** The kind of each items read, in the order sent. */
  readonly asked: readonly string[];
}

/** A personal account whose saved size is `rows`. */
function planner(rows: readonly object[], refused: Refused): Planner {
  const asked: string[] = [];
  const base = taskCloud(TASK_CLOUD_EMAIL);
  const cloud: TaskCloud = {
    ...base,
    user: {
      ...base.user,
      environments: {
        ...base.user.environments,
        personal: "personal-settings",
      },
    },
    environment: {
      ...base.environment,
      transport: async (request) => {
        const kind = new URL(request.url).searchParams.get("kind") ?? "";
        asked.push(kind);
        if (refused(kind)) return { status: 500, text: "{}" };
        return {
          status: 200,
          text: JSON.stringify({
            items: kind === SANDBOX_DEFAULTS_KIND ? rows : [],
          }),
        };
      },
    },
  };
  return { cloud, asked };
}

const answersEvery: Refused = () => false;
const refusesEvery: Refused = () => true;

function plan(subject: Planner, output: Output) {
  return planTaskSandbox(subject.cloud, null, SANDBOX_SELECTION, output);
}

function runtime(json: boolean): RuntimeContext {
  return {
    json,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: "production",
    logger: noopLogger,
  };
}

beforeEach(() => {
  vi.mocked(fetchSandboxCatalogueViaHttp).mockResolvedValue({
    kind: "ok",
    catalogue: sandboxCatalogue(),
  });
  const accepted = summary({ hostId: "host-sbx-1" });
  vi.mocked(createSandboxViaHttp).mockResolvedValue({
    kind: "ok",
    accepted: {
      sandboxId: accepted.id,
      hostId: accepted.hostId,
      sandbox: accepted,
    },
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("the saved sandbox size", () => {
  it("is read as the one item it is, and sizes the sandbox", async () => {
    const subject = planner([SAVED_SIZE], answersEvery);
    const output = recordingOutput();

    const planned = await plan(subject, output);

    expect(subject.asked).toEqual([SANDBOX_DEFAULTS_KIND]);
    expect(planned.quote).toContain("8 vCPU");
    expect(output.humanRequired).not.toHaveBeenCalled();
  });

  it("is used while every other kind fails", async () => {
    const subject = planner(
      [SAVED_SIZE],
      (kind) => kind !== SANDBOX_DEFAULTS_KIND,
    );
    const output = recordingOutput();

    const planned = await plan(subject, output);

    expect(planned.quote).toContain("8 vCPU");
    expect(output.humanRequired).not.toHaveBeenCalled();
  });

  it("is replaced by the standard size when its read fails, said once before the price", async () => {
    const standard = await plan(planner([], answersEvery), recordingOutput());
    const subject = planner([SAVED_SIZE], refusesEvery);
    const output = recordingOutput();
    const context: CommandContext = {
      runtime: runtime(false),
      output,
      progress: vi.fn(),
    };

    const planned = await plan(subject, output);
    await createTaskSandbox(subject.cloud, planned, "task-1", context);

    expect(planned.quote).toBe(standard.quote);
    expect(planned.shape).toEqual(standard.shape);
    expect(vi.mocked(output.humanRequired).mock.calls).toEqual([
      [UNREAD_LINE],
      [`${planned.name} · ${planned.quote}`],
    ]);
    expect(createSandboxViaHttp).toHaveBeenCalledTimes(1);
  });

  it("says nothing when none is saved", async () => {
    const output = recordingOutput();

    await plan(planner([], answersEvery), output);

    expect(output.humanRequired).not.toHaveBeenCalled();
  });

  it("keeps the failed read's line out of JSON output", async () => {
    const subject = planner([SAVED_SIZE], refusesEvery);
    const output = createOutput(runtime(true));
    const progress = vi.fn<CommandContext["progress"]>();
    const context: CommandContext = {
      runtime: runtime(true),
      output,
      progress,
    };

    const planned = await plan(subject, output);
    await createTaskSandbox(subject.cloud, planned, "task-1", context);

    // The price still goes out as progress; the line goes nowhere.
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "sandbox-price" }),
    );
    expect(
      JSON.stringify([
        progress.mock.calls,
        vi.mocked(writeStdout).mock.calls,
        vi.mocked(writeStderr).mock.calls,
      ]),
    ).not.toContain("saved sandbox size");
  });
});
