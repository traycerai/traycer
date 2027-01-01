import { withUpdateContender } from "@traycer-clients/shared/host-update";
import { withDataRootPaths } from "@traycer/protocol/config/data-root";
import { WINDOWS_PROCESS_SCAN_TIMEOUT_MS } from "@traycer/protocol/host/lifecycle-constants";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBootstrapMarker } from "../../../host/bootstrap-log";
import {
  consumeHostStartAdoption,
  publishHostStartAdoption,
  readHostStartAdoptionNonce,
} from "../../../host/host-start-adoption";
import {
  captureSpawnEvidenceBaseline,
  createSpawnEvidenceReader,
  sleep,
} from "../../../host/spawn-evidence";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import { hostHomeDir } from "../../../store/paths";
import { wellKnownCliBinaryPath } from "../../../store/well-known-cli";
import {
  predictServiceCliInvocation,
  resolveServiceCliInvocation,
} from "../../cli-binary";
import {
  serviceLabelFor,
  windowsTaskName,
  type ServiceLabel,
} from "../../label";
import { runWithLeaseAtServiceSpawnEdge } from "../../spawn-edge";
import {
  buildScheduledTaskXml,
  buildWindowsHiddenHostLauncherBytes,
  createWindowsController,
  setWindowsDefinitionDepsForTests,
  setWindowsStartEvidenceDepsForTests,
  setWindowsTaskHiddenProbeForTests,
  setWindowsTaskUserSidReaderForTests,
  windowsHiddenHostLauncherPath,
  type ProcessRunner,
  type WindowsControllerDeps,
} from "../windows";

const CALLER_SID = "S-1-5-21-1000-2000-3000-1001";
const OTHER_SID = "S-1-5-21-1000-2000-3000-1002";
const NO_TIMING_DEPS: WindowsControllerDeps = { now: () => 0 };
const STUCK_INSTANCE = "{11111111-1111-4111-8111-111111111111}";

const STUCK_READ = {
  processId: 4_242,
  created: "639027360001234560",
  ageMs: 5_000,
  children: ["conhost.exe"],
};
type NonceRead = typeof STUCK_READ;

interface ScriptCall {
  readonly script: string;
  readonly timeoutMs: number;
}

function buildCmdLauncherBytes(slotCliPath: string): Buffer {
  const quoteArg = (arg: string): string =>
    `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
  const vbsLiteral = (value: string): string =>
    `"${value.replace(/"/g, '""')}"`;
  const initialCommandLine = [slotCliPath, "host", "start"]
    .map(quoteArg)
    .join(" ");
  const body = [
    "Option Explicit",
    "Dim shell",
    "Dim exitCode",
    "Dim commandLine",
    "Dim nonceFile",
    'Set shell = CreateObject("WScript.Shell")',
    `commandLine = ${vbsLiteral(initialCommandLine)}`,
    'nonceFile = "host-start-nonce-fixture.tmp"',
    'exitCode = shell.Run("cmd.exe /d /s /c " & commandLine, 0, True)',
    "WScript.Quit exitCode",
    "",
  ].join("\r\n");
  return Buffer.from(`\uFEFF${body}`, "utf16le");
}

interface TestHarness {
  readonly root: string;
  readonly dataRoot: string;
  readonly label: ServiceLabel;
  readonly taskName: string;
  readonly slotCliPath: string;
  readonly launcherPath: string;
  readonly taskXml: string;
}

async function createTestHarness(): Promise<TestHarness> {
  const root = await mkdtemp(join(tmpdir(), "traycer-windows-stuck-heal-"));
  const dataRoot = join(root, ".traycer");
  await mkdir(dataRoot, { recursive: true });
  const label = serviceLabelFor("staging");
  return withDataRootPaths(dataRoot, async () => {
    const slotCliPath = wellKnownCliBinaryPath(label.environment);
    await mkdir(dirname(slotCliPath), { recursive: true });
    await writeFile(slotCliPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await chmod(slotCliPath, 0o755);
    const launcherPath = windowsHiddenHostLauncherPath(label);
    const taskXml = buildScheduledTaskXml(
      {
        windowsBootRunLevel: null,
        label,
        cli: { command: slotCliPath, args: [] },
      },
      CALLER_SID,
      true,
    );
    return {
      root,
      dataRoot,
      label,
      taskName: windowsTaskName(label),
      slotCliPath,
      launcherPath,
      taskXml,
    };
  });
}

/** The task's XML as the look for a stuck launcher returns it. */
const definitionOf = (taskXml: string): string =>
  Buffer.from(taskXml, "utf8").toString("base64");

const ok = (stdout: string) => ({ stdout, stderr: "", exitCode: 0 });

/** Task Scheduler and the process table, as the controller's commands see them. */
class FakeWindows {
  readonly verbs: string[] = [];
  readonly scans: ScriptCall[] = [];
  readonly retireScripts: string[] = [];
  stateReads = 0;
  retireReport = "stopped";
  onRun: (count: number) => Promise<void> = async () => undefined;
  onScan: () => Promise<void> = async () => undefined;
  onRetire: () => Promise<void> = async () => undefined;
  definition: string;

  constructor(
    private readonly nonceReads: readonly NonceRead[],
    private readonly taskStates: readonly string[],
    taskXml: string,
  ) {
    this.definition = definitionOf(taskXml);
  }

  readonly runner: ProcessRunner = async (command, args, { timeoutMs }) => {
    if (command === "schtasks") {
      const verb = args[0] ?? "";
      this.verbs.push(verb);
      if (verb === "/Run") {
        await this.onRun(this.verbs.filter((seen) => seen === "/Run").length);
      }
      return ok("");
    }
    const script = args[args.length - 1] ?? "";
    if (script.includes("host-start-nonce-")) {
      this.scans.push({ script, timeoutMs });
      await this.onScan();
      return ok(
        JSON.stringify({
          definition: this.definition,
          instances: [STUCK_INSTANCE],
          nonceReads: this.nonceReads,
        }),
      );
    }
    if (script.includes("$instance.Stop()")) {
      this.verbs.push("retire");
      this.retireScripts.push(script);
      await this.onRetire();
      return ok(this.retireReport);
    }
    if (script.includes("[int]$task.State")) {
      const index = Math.min(this.stateReads, this.taskStates.length - 1);
      this.stateReads += 1;
      return ok(this.taskStates[index] ?? "");
    }
    throw new Error(`unexpected command: ${command} ${script}`);
  };
}

describe("a Windows start that finds the previous launcher stuck in cmd.exe", () => {
  let harness: TestHarness;
  let oldLauncher: Buffer;
  let taskReads: number;

  beforeEach(async () => {
    setWindowsTaskUserSidReaderForTests(() => CALLER_SID);
    setWindowsTaskHiddenProbeForTests(async () => false);
    setWindowsStartEvidenceDepsForTests({
      captureBaseline: (environment) =>
        captureSpawnEvidenceBaseline(environment),
      createEvidenceReader: (baseline) => createSpawnEvidenceReader(baseline),
      sleep,
      verifyTimeoutMs: 30,
      verifyPollMs: 5,
    });
    harness = await createTestHarness();
    const { taskXml } = harness;
    taskReads = 0;
    setWindowsDefinitionDepsForTests({
      queryTaskXml: async () => {
        taskReads += 1;
        return { kind: "xml", xml: taskXml };
      },
      predictCli: (label) =>
        predictServiceCliInvocation({
          environment: label.environment,
          override: null,
          allowSelfInvocation: false,
        }),
      resolveCli: (label) =>
        resolveServiceCliInvocation({
          environment: label.environment,
          override: null,
          allowSelfInvocation: false,
        }),
    });
    oldLauncher = buildCmdLauncherBytes(harness.slotCliPath);
    await mkdir(dirname(harness.launcherPath), { recursive: true });
    await writeFile(harness.launcherPath, oldLauncher);
  });

  afterEach(async () => {
    setWindowsStartEvidenceDepsForTests(null);
    setWindowsDefinitionDepsForTests(null);
    setWindowsTaskHiddenProbeForTests(null);
    setWindowsTaskUserSidReaderForTests(null);
    await rm(harness.root, { recursive: true, force: true });
  });

  const currentLauncher = (): Buffer =>
    buildWindowsHiddenHostLauncherBytes(
      { command: harness.slotCliPath, args: [] },
      harness.label,
    );

  const start = (windows: FakeWindows): Promise<void> =>
    createWindowsController(windows.runner, NO_TIMING_DEPS).start(
      harness.label,
      harness.dataRoot,
    );

  const writeStartingMarker = (): Promise<void> =>
    withDataRootPaths(harness.dataRoot, () =>
      writeBootstrapMarker(harness.label.environment, "starting", {
        shell: undefined,
        args: undefined,
        bundle: undefined,
        exitCode: undefined,
        signal: undefined,
        error: undefined,
        exitMeaning: undefined,
        report: undefined,
        stderrTail: undefined,
        attemptId: undefined,
        supervisorPid: process.pid,
      }),
    );

  const noSpawnEvidence = {
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    details: { registrationCommitted: true },
  };

  it("replaces the launcher, ends that one task instance and starts once more on the same grant", async () => {
    const windows = new FakeWindows([STUCK_READ], ["4", "3"], harness.taskXml);
    let launcherAtRetire: Buffer | null = null;
    let publications = 0;
    let acknowledged = false;
    windows.onRetire = async () => {
      launcherAtRetire = await readFile(harness.launcherPath);
    };
    windows.onRun = async (count) => {
      if (count !== 2) return;
      // What the relaunched supervisor does with `--find-adoption-nonce`.
      const { environment, id } = harness.label;
      const consumed = await consumeHostStartAdoption(
        environment,
        id,
        await readHostStartAdoptionNonce(environment, id),
      );
      if (consumed.kind !== "grant") throw new Error(consumed.kind);
      acknowledged = await consumed.grant.acknowledgeSpawn();
      await writeStartingMarker();
    };

    await withDataRootPaths(harness.dataRoot, async () => {
      const contender = {
        hostHomeDir: hostHomeDir(harness.label.environment),
        reason: "windows-stuck-launcher-heal-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "recovery-maintenance" as const,
      };
      const outcome = await withUpdateContender(contender, (capability) =>
        runWithLeaseAtServiceSpawnEdge(
          () => {
            publications += 1;
            return publishHostStartAdoption(
              capability,
              { ...contender, environment: harness.label.environment },
              harness.label.id,
              "terminal",
            );
          },
          () => start(windows),
        ),
      );
      expect(outcome.kind).toBe("ran");
    });

    expect(windows.verbs).toEqual(["/Run", "retire", "/Run"]);
    expect(windows.stateReads).toBe(2);
    expect(windows.retireScripts[0]).toContain(
      `$predecessors = @('${STUCK_INSTANCE}')`,
    );
    expect(windows.retireScripts[0]).toContain(
      createHash("sha256").update(harness.taskXml, "utf8").digest("hex"),
    );
    // One in front of each `/Run`. Between the look and the stop a busy
    // computer can take longer for one than its limit.
    expect(taskReads).toBe(2);
    expect(launcherAtRetire).toEqual(currentLauncher());
    expect(publications).toBe(1);
    expect(acknowledged).toBe(true);
  });

  it("heals once: looks for this task's launcher, and for the same cmd.exe again right before the stop", async () => {
    const windows = new FakeWindows([STUCK_READ], ["3"], harness.taskXml);

    await expect(start(windows)).rejects.toMatchObject(noSpawnEvidence);

    expect(windows.scans).toHaveLength(1);
    expect(windows.verbs).toEqual(["/Run", "retire", "/Run", "/Query"]);
    const scan = windows.scans[0]?.script ?? "";
    expect(windows.scans[0]?.timeoutMs).toBe(WINDOWS_PROCESS_SCAN_TIMEOUT_MS);
    expect(scan).toContain(`.GetTask('${harness.taskName}').Xml`);
    expect(scan).toContain(`$scheduler '${harness.taskName}'`);
    expect(scan).toContain(
      `Test-Line $_ 'wscript.exe' '${harness.launcherPath}'`,
    );
    const order = ["$instances = @(", "$now = ", "$table = @("].map((text) =>
      scan.indexOf(text),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);

    const retire = windows.retireScripts[0] ?? "";
    const sameProcess = retire.indexOf(
      `$_.ProcessId -eq ${STUCK_READ.processId} -and [string]$_.CreationDate.ToUniversalTime().Ticks -eq '${STUCK_READ.created}'`,
    );
    const movedOn = retire.indexOf("[Console]::Out.Write('moved-on'); exit 0");
    expect(sameProcess).toBeGreaterThan(-1);
    expect(movedOn).toBeGreaterThan(sameProcess);
    expect(retire.indexOf("$instance.Stop()")).toBeGreaterThan(movedOn);
  });

  it("ends nothing when the host arrives after the check", async () => {
    const windows = new FakeWindows([STUCK_READ], ["4"], harness.taskXml);
    windows.onScan = writeStartingMarker;

    await start(windows);

    expect(windows.verbs).toEqual(["/Run"]);
  });

  it.each(["stopped", "moved-on"])(
    "accepts a host that arrives during the stop (%s)",
    async (report) => {
      const windows = new FakeWindows([STUCK_READ], ["4"], harness.taskXml);
      windows.retireReport = report;
      windows.onRetire = writeStartingMarker;

      await start(windows);

      expect(windows.verbs).toEqual(["/Run", "retire"]);
    },
  );

  it.each(["changed", "moved-on", "refused", ""])(
    "does not start again when the stop reports '%s'",
    async (report) => {
      const windows = new FakeWindows([STUCK_READ], ["4"], harness.taskXml);
      windows.retireReport = report;

      await expect(start(windows)).rejects.toMatchObject(noSpawnEvidence);

      expect(windows.verbs).toEqual(["/Run", "retire", "/Query"]);
    },
  );

  it.each<[string, (() => boolean) | undefined, readonly string[]]>([
    ["leaves", () => true, ["/Run", "/Query"]],
    ["ends", undefined, ["/Run", "retire", "/Run", "/Query"]],
  ])(
    "%s a stuck launcher in a recovery start whose /Run guard is %s",
    async (_name, canRun, verbs) => {
      const windows = new FakeWindows([STUCK_READ], ["3"], harness.taskXml);

      await expect(
        withDataRootPaths(harness.dataRoot, () =>
          createWindowsController(
            windows.runner,
            NO_TIMING_DEPS,
          ).startForWindowsRecovery(harness.label, canRun),
        ),
      ).rejects.toMatchObject(noSpawnEvidence);

      expect(windows.verbs).toEqual(verbs);
    },
  );

  it.each<[string, readonly NonceRead[]]>([
    [
      "the cmd.exe is running the CLI",
      [
        {
          ...STUCK_READ,
          ageMs: 60_000,
          children: ["conhost.exe", "traycer.exe"],
        },
      ],
    ],
    [
      "the cmd.exe is younger than five seconds",
      [{ ...STUCK_READ, ageMs: 4_999 }],
    ],
    ["the launcher is past its cmd.exe, or never had one", []],
  ])("leaves a slow start alone when %s", async (_name, nonceReads) => {
    const windows = new FakeWindows(nonceReads, ["4"], harness.taskXml);

    await expect(start(windows)).rejects.toMatchObject(noSpawnEvidence);

    expect(windows.scans).toHaveLength(1);
    expect(windows.verbs).toEqual(["/Run", "/Query"]);
    expect(await readFile(harness.launcherPath)).toEqual(oldLauncher);
  });

  it.each<[string, (taskXml: string) => string]>([
    [
      "cannot be decoded",
      (taskXml) => definitionOf(taskXml).replace(/^.{4}/u, "$&*"),
    ],
    [
      "names another account",
      (taskXml) => definitionOf(taskXml.replaceAll(CALLER_SID, OTHER_SID)),
    ],
    [
      "has another action",
      (taskXml) =>
        definitionOf(
          taskXml.replace(
            /<Command>.*<\/Command>/u,
            "<Command>wscript.exe</Command>",
          ),
        ),
    ],
  ])(
    "ends and writes nothing when the task it looked at %s",
    async (_name, definition) => {
      const windows = new FakeWindows([STUCK_READ], ["4"], harness.taskXml);
      windows.definition = definition(harness.taskXml);

      await expect(start(windows)).rejects.toMatchObject(noSpawnEvidence);

      expect(windows.scans).toHaveLength(1);
      expect(windows.verbs).toEqual(["/Run", "/Query"]);
      expect(await readFile(harness.launcherPath)).toEqual(oldLauncher);
    },
  );
});
