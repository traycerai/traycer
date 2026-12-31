import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { ServiceController, ServiceLabel } from "../index";

vi.mock("../home-binding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../home-binding")>();
  const os = await import("node:os");
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      accountHome: () => os.homedir(), // home-use homedir fixture service account probe
    },
  };
});

// Test 31b's bootstrap half (T08 ruling 11), where finding 4 lived: the
// lifecycle's `not-installed` branch with a bootstrap (`host install`, and
// ensure's register, on a machine read as not installed) registers through
// the REAL Windows controller's `install`, on a fake process runner. The
// caller's task appears, disabled by its owner, before the create's own
// read. The write must carry Enabled=false, make no `/Run`, and the
// lifecycle must end with the typed kept-disabled warning - the report that
// crosses the controller -> lifecycle seam, which this branch once dropped.
// `install-lifecycle.test.ts` 49a pins the same seam from the lifecycle side
// with a controller that only reports; this drives the report's real source.
// (`host apply` never reaches this branch: with no bootstrap it leaves an
// unregistered service alone.)

const TEST_HOME = mkdtempSync(join(tmpdir(), "traycer-bootstrap-31b-"));
const TEST_CLI_PATH = join(TEST_HOME, "production", "bin", "traycer.exe");
mkdirSync(dirname(TEST_CLI_PATH), { recursive: true });
writeFileSync(TEST_CLI_PATH, "test cli");
chmodSync(TEST_CLI_PATH, 0o755);

const mocks = vi.hoisted(() => ({
  controller: null as ServiceController | null,
}));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    cliInstallHomeDir: (environment: string) => join(TEST_HOME, environment),
    hostHomeDir: (environment: string) => join(TEST_HOME, "host", environment),
  };
});
vi.mock("../../host/pid-metadata", () => ({
  readHostPidMetadata: async () => null,
  removeHostPidMetadata: async () => undefined,
  readHostPidMetadataEvidence: async () => ({ kind: "absent" as const }),
}));
vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
  };
});
vi.mock("../index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../index")>();
  return {
    ...actual,
    createServiceController: (): ServiceController => {
      if (mocks.controller === null) {
        throw new Error("no controller installed for this test");
      }
      return mocks.controller;
    },
    serviceLabelFor: (): ServiceLabel => LABEL,
  };
});
vi.mock("../cli-binary", () => ({
  resolveServiceCliInvocation: async () => ({
    command: TEST_CLI_PATH,
    args: [],
  }),
}));

import { captureSpawnEvidenceBaseline } from "../../host/spawn-evidence";
import { NO_INSTALL_PHASE_HOOKS } from "../../installer";
import { ProcessRunError } from "../process-runner";
import { createServiceInstallLifecycle } from "../install-lifecycle";
import { CLI_ERROR_CODES } from "../../runner/errors";
import {
  buildScheduledTaskXml,
  createWindowsController,
  setWindowsDefinitionDepsForTests,
  setWindowsTaskInstallDepsForTests,
  setWindowsStartEvidenceDepsForTests,
  windowsRedefinedTaskXml,
  setWindowsTaskUserSidReaderForTests,
  type ProcessRunner,
  type ScheduledTaskXmlQuery,
} from "../platforms/windows";
import { SERVICE_KEPT_DISABLED_WARNING } from "../registration-owner";

const LABEL: ServiceLabel = {
  id: "ai.traycer.host",
  displayName: "Traycer Host",
  environment: "production",
  devSlot: null,
};

const CALLER_SID = "S-1-5-21-1000-2000-3000-1001";
const CLI = { command: TEST_CLI_PATH, args: [] };

function callerTaskXml(enabled: boolean): string {
  return windowsRedefinedTaskXml(
    buildScheduledTaskXml(
      { label: LABEL, cli: CLI, windowsBootRunLevel: null },
      CALLER_SID,
      enabled,
    ),
    { command: TEST_CLI_PATH, argumentsLine: "host start" },
  );
}

interface RecordedCall {
  readonly command: string;
  readonly args: readonly string[];
}

afterEach(() => {
  mocks.controller = null;
  setWindowsDefinitionDepsForTests(null);
  setWindowsStartEvidenceDepsForTests(null);
  setWindowsTaskInstallDepsForTests(null);
  setWindowsTaskUserSidReaderForTests(null);
});

it.each([
  {
    startsAtBoot: false,
    staleAction: false,
    enabled: false,
    deny: null,
    expectedVerbs:
      process.platform === "win32" ? ["/Create", "stop"] : ["/Create"],
  },
  {
    startsAtBoot: true,
    staleAction: false,
    enabled: false,
    deny: null,
    expectedVerbs: process.platform === "win32" ? ["stop"] : [],
  },
  {
    startsAtBoot: true,
    staleAction: true,
    enabled: false,
    deny: null,
    expectedVerbs:
      process.platform === "win32" ? ["/Create", "stop"] : ["/Create"],
  },
  {
    startsAtBoot: true,
    staleAction: true,
    enabled: true,
    deny: "after-stop",
    expectedVerbs: ["/Create", "stop", "/Run"],
  },
  {
    startsAtBoot: true,
    staleAction: true,
    enabled: true,
    deny: "before-stop",
    expectedVerbs: ["/Create"],
  },
])(
  "host swap follows startup mode: boot=$startsAtBoot stale=$staleAction enabled=$enabled deny=$deny",
  async ({ startsAtBoot, staleAction, enabled, deny, expectedVerbs }) => {
    const definition = buildScheduledTaskXml(
      {
        label: LABEL,
        cli: CLI,
        windowsBootRunLevel: startsAtBoot ? "HighestAvailable" : null,
      },
      CALLER_SID,
      enabled,
    );
    let registered = staleAction
      ? windowsRedefinedTaskXml(definition, {
          command: TEST_CLI_PATH,
          argumentsLine: "host start",
        })
      : definition;
    const old = registered;
    setWindowsTaskUserSidReaderForTests(() => CALLER_SID);
    setWindowsDefinitionDepsForTests({
      queryTaskXml: async () => ({ kind: "xml", xml: registered }),
      predictCli: async () => CLI,
      resolveCli: async () => CLI,
    });
    const verbs: string[] = [];
    const windows = createWindowsController(
      async (command, args) => {
        if (command === "schtasks") verbs.push(args[0] ?? "");
        if (args[0] === "/Create") {
          if (
            deny === "before-stop" ||
            (deny === "after-stop" && verbs.includes("stop"))
          ) {
            throw new ProcessRunError(
              "unsafe scheduler text",
              command,
              args,
              1,
              "",
              "Access is denied.",
            );
          }
          const xmlPath = args[args.indexOf("/XML") + 1] ?? "";
          registered = (await readFile(xmlPath, "utf16le")).slice(1);
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      { now: () => 0 },
    );
    const noFurtherPoll = async (): Promise<void> => {
      throw new Error("expected the launched host");
    };
    setWindowsStartEvidenceDepsForTests({
      captureBaseline: captureSpawnEvidenceBaseline,
      createEvidenceReader: () => ({
        collect: async () =>
          verbs.includes("/Run")
            ? {
                kind: "pid-metadata",
                pid: 12,
                marker: null,
                reason: "fresh host",
              }
            : null,
      }),
      sleep: noFurtherPoll,
      verifyTimeoutMs: 50,
      verifyPollMs: 5,
    });
    mocks.controller = {
      ...windows,
      status: async () => ({
        state: enabled ? "running" : "stopped",
        version: null,
        listenUrl: null,
        pid: null,
      }),
      stop: async () => {
        verbs.push("stop");
      },
    };
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    if (deny === "before-stop") {
      await expect(handle.lifecycle.beforeSwap()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_DEFINITION_REFRESH_FAILED,
      });
      expect(registered).toBe(old);
    } else {
      await handle.lifecycle.beforeSwap();
      await handle.lifecycle.afterSwap();
      expect(handle.state.postSwapError).toBeNull();
      expect(handle.state.postSwapWarning).toBe(
        enabled ? null : SERVICE_KEPT_DISABLED_WARNING,
      );
      expect(registered).toBe(definition);
    }
    expect(verbs).toEqual(expectedVerbs);
  },
);

it("a running host stays up when both definition reads fail during pre-swap repair", async () => {
  setWindowsTaskUserSidReaderForTests(() => CALLER_SID);
  const answers: readonly ScheduledTaskXmlQuery[] = [
    { kind: "failed", reason: "scheduler access denied" },
    { kind: "failed", reason: "scheduler access denied" },
  ];
  let reads = 0;
  setWindowsDefinitionDepsForTests({
    queryTaskXml: async () => {
      const answer = answers[Math.min(reads, answers.length - 1)];
      reads += 1;
      if (answer === undefined) throw new Error("unreachable");
      return answer;
    },
    predictCli: async () => {
      throw new Error("not used");
    },
    resolveCli: async () => {
      throw new Error("not used");
    },
  });
  const osCalls: RecordedCall[] = [];
  const run: ProcessRunner = async (command, args) => {
    osCalls.push({ command, args: [...args] });
    return { stdout: "", stderr: "", exitCode: 0 };
  };
  const windows = createWindowsController(run, { now: () => 0 });
  const stop = vi.fn(async () => undefined);
  mocks.controller = {
    ...windows,
    status: async () => ({
      state: "running",
      version: null,
      listenUrl: null,
      pid: null,
    }),
    stop,
  };

  const handle = createServiceInstallLifecycle({
    stagedUpdate: false,
    command: "host install",
    environment: "production",
    bootstrap: null,
    force: false,
    onWillStopHost: null,
    hooks: NO_INSTALL_PHASE_HOOKS,
  });
  await expect(handle.lifecycle.beforeSwap()).rejects.toMatchObject({
    code: CLI_ERROR_CODES.SERVICE_DEFINITION_REFRESH_FAILED,
  });
  expect(reads).toBe(2);
  expect(stop).not.toHaveBeenCalled();
  expect(osCalls).toEqual([]);
});
afterAll(async () => {
  await rm(TEST_HOME, { recursive: true, force: true });
});

describe("31b (bootstrap): the lifecycle's not-installed branch over the real Windows controller, a disabled task appearing before the create's read", () => {
  it("the write carries Enabled=false, 0 /Run, and postSwapWarning is SERVICE_KEPT_DISABLED_WARNING", async () => {
    setWindowsTaskUserSidReaderForTests(() => CALLER_SID);
    // The preflight and gate reads find nothing; the confirm-read after
    // staging finds this account's task, disabled by its owner.
    const answers: readonly ScheduledTaskXmlQuery[] = [
      { kind: "absent" },
      { kind: "absent" },
      { kind: "xml", xml: callerTaskXml(false) },
    ];
    let reads = 0;
    setWindowsDefinitionDepsForTests({
      queryTaskXml: async () => {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (answer === undefined) throw new Error("unreachable");
        return answer;
      },
      predictCli: async () => {
        throw new Error("not used");
      },
      resolveCli: async () => {
        throw new Error("not used");
      },
    });
    const staged: boolean[] = [];
    setWindowsTaskInstallDepsForTests({
      stageTaskDefinition: async (_options, _userId, settingsEnabled) => {
        staged.push(settingsEnabled);
        return {
          tmpDir: join(TEST_HOME, "stage"),
          xmlPath: join(TEST_HOME, `stage-${String(staged.length)}.xml`),
        };
      },
      removeStagedTaskDefinition: async () => undefined,
    });
    const osCalls: RecordedCall[] = [];
    const run: ProcessRunner = async (command, args) => {
      osCalls.push({ command, args: [...args] });
      return { stdout: "", stderr: "", exitCode: 0 };
    };
    const windows = createWindowsController(run, { now: () => 0 });
    // Every verb but `install` is the lifecycle's view of a machine with no
    // registration; `install` is the real controller's.
    mocks.controller = {
      ...windows,
      status: async () => ({
        state: "not-installed",
        version: null,
        listenUrl: null,
        pid: null,
      }),
    };

    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: { enableLinger: false, allowSelfInvocation: true },
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    await handle.lifecycle.beforeSwap();
    await handle.lifecycle.afterSwap();

    expect(handle.state.postSwapAction).toBe("install");
    expect(handle.state.postSwapWarning).toEqual(SERVICE_KEPT_DISABLED_WARNING);
    expect(handle.state.postSwapError).toBeNull();
    expect(staged).toEqual([true, false]);
    const schtasks = osCalls.filter((call) => call.command === "schtasks");
    expect(schtasks.filter((call) => call.args[0] === "/Create")).toHaveLength(
      1,
    );
    expect(schtasks.filter((call) => call.args[0] === "/Run")).toEqual([]);
  });
});
