import { submittedJob } from "@traycer-clients/shared/test-fixtures/submitted-job";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProcessRunner } from "../../service/platforms/macos";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const service = vi.hoisted(() => ({
  running: false,
  packaged: false,
  publishedPid: 0,
  duringUnregister: vi.fn<() => void>(),
  platform: "linux",
  taskFile: "ENOENT",
  calls: [] as string[],
  runner: vi.fn<ProcessRunner>(),
  onRequest: vi.fn<() => Promise<void>>(),
}));
// Model a systemd boot even on workers without /run/systemd/system.
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    lstat: (
      path: import("node:fs").PathLike,
      opts: import("node:fs").StatOptions | undefined,
    ) => fs.lstat(path === "/run/systemd/system" ? root : path, opts),
    // Task Scheduler's own file, which a real Windows worker would answer for.
    open: async (...args: Parameters<typeof fs.open>) => {
      if (!String(args[0]).includes("System32\\Tasks\\"))
        return fs.open(...args);
      if (service.taskFile === "readable")
        return fs.open(import.meta.filename, "r");
      throw Object.assign(new Error(service.taskFile), {
        code: service.taskFile,
      });
    },
  };
});
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  platform: () => service.platform,
}));
vi.mock("../../service/process-runner", async (original) => ({
  ...(await original<typeof import("../../service/process-runner")>()),
  runCommand: service.runner,
}));
vi.mock("../../store/well-known-cli", async (original) => ({
  ...(await original<typeof import("../../store/well-known-cli")>()),
  isPackagedRun: async () => service.packaged,
}));
vi.mock("../../host/cgroup-relocation", async (original) => ({
  ...(await original<typeof import("../../host/cgroup-relocation")>()),
  assertNotInsideHostUnit: async () => {},
}));
vi.mock("../../store/process-identity", async (original) => ({
  ...(await original<typeof import("../../store/process-identity")>()),
  getPublishedProcessIdentityVerdict: async () =>
    service.running ? "current" : "dead",
}));
vi.mock("../../host/lifecycle-probe", async (original) => {
  const actual = await original<typeof import("../../host/lifecycle-probe")>();
  return {
    ...actual,
    writeTextAtomically: async (path: string, text: string) => {
      await actual.writeTextAtomically(path, text);
      if (path.endsWith("remove-during-backoff.json"))
        await service.onRequest();
    },
  };
});
vi.mock("../../service/home-binding", async (original) => ({
  ...(await original<typeof import("../../service/home-binding")>()),
  serviceManagerRunsThisHome: () => true,
}));
import { buildHostStopCommand } from "../host-stop";
import { serviceUninstallCommand } from "../service-uninstall";
import { ownProcessStartIdentity } from "../../store/process-identity";
import { makeCtx } from "./command-test-support";
import {
  cliInstallHomeDir,
  hostHomeDir,
  hostInstallDir,
  hostStopIntentPath,
} from "../../store/paths";
import {
  writeSupervisorRecords,
  removeSupervisorRecords,
} from "../../host/lifecycle-files";
import {
  buildPreviousExit,
  writePreviousExitRecord,
} from "../../host/previous-exit-record";
import {
  crashBackoffRequest,
  CRASH_REMOVAL_CAPABILITY,
} from "../../host/crash-removal";
import { runHostUninstall, type HostUninstallArgs } from "../host-uninstall";
import { hostRemovalCheckCommand } from "../host-removal-check";
import { createMacosController } from "../../service/platforms/macos";
import { createLinuxController } from "../../service/platforms/linux";
import { serviceLabelFor, serviceManifestPath } from "../../service/label";
import {
  setWindowsTaskUserSidReaderForTests,
  setWindowsDefinitionDepsForTests,
} from "../../service/platforms/windows";
import { uninstallHost } from "../../installer";
import { noopLogger } from "../../logger";

const platform = process.platform;
const executable = process.execPath;
const root = hostHomeDir("production");
const file = join(hostInstallDir("production"), "test-install");
const identity = ownProcessStartIdentity();
if (identity === null) throw new Error("Test worker identity unavailable");
let attempt: string;
let macState: string;
let systemd: string;
let parent: number;
let viewer: boolean;
function crash() {
  attempt = randomUUID();
  writePreviousExitRecord(
    "production",
    buildPreviousExit({
      attemptId: attempt,
      kind: "crashed",
      exitCode: 1,
      signal: null,
      endedAtMs: Date.now(),
      report: null,
    }),
  );
}
async function start(supported: boolean) {
  if (identity === null) throw new Error("Missing supervisor identity");
  const startedAt = new Date().toISOString();
  service.running = true;
  await writeSupervisorRecords("production", {
    record: {
      v: 1,
      pid: process.pid,
      cliVersion: "2.0.1",
      capabilities: supported ? [CRASH_REMOVAL_CAPABILITY] : [],
      startedAt,
    },
    runState: {
      v: 1,
      supervisorPid: process.pid,
      supervisorStartIdentity: identity,
      admission: "unattended",
      origin: null,
      adopted: false,
      lastPresence: null,
      updatedAt: startedAt,
    },
  });
  crash();
}
async function exit() {
  await removeSupervisorRecords("production", process.pid, "all");
  service.running = false;
}
async function backoff() {
  if (identity === null) throw new Error("Missing supervisor identity");
  expect(
    await crashBackoffRequest("production", identity, attempt).accept(),
  ).toBe(true);
  await exit();
}
function usePlatform(name: string) {
  service.platform = name;
  Object.defineProperty(process, "platform", { value: name });
}
beforeEach(() => {
  mkdirSync(hostInstallDir("production"), { recursive: true });
  writeFileSync(file, "fixture");
  service.calls = [];
  service.taskFile = "ENOENT";
  service.duringUnregister.mockReset();
  service.packaged = false;
  service.publishedPid = 0;
  service.running = false;
  service.onRequest.mockReset().mockImplementation(backoff);
  macState = "";
  systemd = "not-found";
  parent = process.pid;
  viewer = false;
  setWindowsDefinitionDepsForTests({
    queryTaskXml: async () => ({ kind: "absent" }),
    predictCli: async () => {
      throw new Error("no registration");
    },
    resolveCli: async () => {
      throw new Error("no registration");
    },
  });
  service.runner.mockImplementation(async (command, args) => {
    service.calls.push(command + " " + args.slice(0, 3).join(" "));
    if (command === "systemctl") {
      if (args.includes("stop") || args.includes("disable")) await exit();
      if (systemd === "offline")
        return {
          exitCode: 1,
          stderr: "Failed to connect to bus: No medium found",
          stdout: "",
        };
      return {
        exitCode: 0,
        stderr: "",
        stdout: `LoadState=${systemd}\nUnitFileState=\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n`,
      };
    }
    if (command === "launchctl") {
      const target = args[1] ?? "";
      if (args[0] === "bootout") {
        service.duringUnregister();
        if (
          target.endsWith("/ai.traycer.host.agent") &&
          macState === "submitted"
        ) {
          macState = "";
          await exit();
        }
        if (target.endsWith("/ai.traycer.host")) macState = "";
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (macState === "submitted" && target.endsWith("/ai.traycer.host.agent"))
        return {
          exitCode: 0,
          stdout: `${target} = {\npath = (submitted by smd.516)\ntype = Submitted\nmanaged_by = com.apple.xpc.ServiceManagement\nactive count = 1\nstate = running\npid = ${process.pid}\n}\n`,
          stderr: "",
        };
      if (
        (macState === "desktop" || macState === "dual") &&
        target.endsWith("/ai.traycer.host.agent")
      )
        return {
          exitCode: 0,
          stdout:
            "path = /Applications/Traycer.app/Contents/Library/LaunchAgents/ai.traycer.host.agent.plist\n" +
            (macState === "desktop"
              ? "state = running\npid = " + process.pid + "\n"
              : "state = spawn failed\n"),
          stderr: "",
        };
      if (
        macState &&
        macState !== "desktop" &&
        macState !== "submitted" &&
        target.endsWith("/ai.traycer.host")
      )
        return {
          exitCode: 0,
          stdout: `${target} = {\n\tpath = /Library/LaunchAgents/ai.traycer.host.plist\n\tstate = ${macState}\n\truns = 3\n}\n`,
          stderr: "",
        };
      return { exitCode: 113, stdout: "", stderr: "Could not find service" };
    }
    if (
      command === "powershell.exe" &&
      args.some((arg) => arg.includes("Win32_Process"))
    )
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify([
          {
            ProcessId: process.pid,
            ParentProcessId: 1,
            ClaimedParentProcessId: 1,
            Created: 0,
            Slot: false,
          },
          {
            ProcessId: 90001,
            ParentProcessId: parent,
            ClaimedParentProcessId: process.pid,
            Created: 0,
            Slot: viewer,
          },
        ]),
      };
    throw new Error("Unexpected manager operation " + command);
  });
});
afterEach(() => {
  usePlatform(platform);
  Object.defineProperty(process, "execPath", { value: executable });
  setWindowsTaskUserSidReaderForTests(null);
  vi.useRealTimers();
  setWindowsDefinitionDepsForTests(null);
  rmSync(root, { force: true, recursive: true });
});
function remove(args: HostUninstallArgs) {
  return removeThen(args, () => {});
}
function removeThen(args: HostUninstallArgs, afterFiles: () => void) {
  return runHostUninstall(
    args,
    { environment: "production", logger: noopLogger, progress: () => {} },
    {
      createServiceController: () =>
        service.platform === "darwin"
          ? createMacosController(null)
          : service.platform === "linux"
            ? createLinuxController(null)
            : {
                uninstall: async () => {
                  service.calls.push("unregister");
                  service.duringUnregister();
                },
                status: async () => ({
                  state: "not-installed",
                  pid: null,
                  version: null,
                  listenUrl: null,
                }),
              },
      readPublishedHost: async () =>
        service.publishedPid
          ? { pid: service.publishedPid, startIdentity: identity }
          : null,
      probeProcessExited: async (pid) =>
        service.running && pid === process.pid ? "current" : "dead",
      uninstallHost: async (options) => {
        const removed = await uninstallHost(options);
        afterFiles();
        return removed;
      },
    },
    {
      uninstall: (controller, options) => controller.uninstall(options),
      verifyMutationCapability: async () => {},
      discardAttemptRecord: null,
    },
  );
}
const modes = [
  { all: false, force: false },
  { all: false, force: true },
  { all: true, force: false },
  { all: true, force: true },
];
for (const os of ["darwin", "linux", "win32"]) {
  it.each(modes)(
    os + " removes after an acknowledged crash and exit, all=$all force=$force",
    async (args) => {
      usePlatform(os);
      await start(true);
      await expect(remove(args)).resolves.toMatchObject({ exitCode: 0 });
      expect(service.onRequest).toHaveBeenCalledOnce();
      expect(existsSync(file)).toBe(false);
      expect(existsSync(hostStopIntentPath("production"))).toBe(false);
    },
  );
  it(
    os +
      " offers Remove without stopping anything, then prepares and requires a stopped host",
    async () => {
      usePlatform(os);
      await start(true);
      await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
        data: { kind: "relaunching" },
      });
      expect(service.onRequest).not.toHaveBeenCalled();
      await expect(
        remove({ all: false, force: false, prepareRemoval: true }),
      ).resolves.toMatchObject({ data: { stopped: true } });
      expect(existsSync(file)).toBe(true);
      await expect(
        remove({ all: true, force: false, requireStopped: true }),
      ).resolves.toMatchObject({ exitCode: 0 });
      expect(service.onRequest).toHaveBeenCalledOnce();
      expect(existsSync(file)).toBe(false);
    },
  );
}
it.each([
  { os: "linux", retained: false },
  { os: "win32", retained: false },
  // launchd cannot see a login item that is registered but not loaded.
  { os: "darwin", retained: null },
])(
  "says what the service manager confirmed after a clean removal on $os",
  async ({ os, retained }) => {
    usePlatform(os);
    const result = await remove({ all: true, force: false });
    expect(result.data).toMatchObject({
      serviceManagerClear: true,
      serviceRegistrationRetained: retained,
    });
    expect(result.human).toContain(
      retained === false
        ? "removed the OS service"
        : "could not confirm it is gone",
    );
  },
);
it.each(["EPERM", "EACCES", "readable"])(
  "leaves the Windows task unconfirmed while its file is %s",
  async (answer) => {
    usePlatform("win32");
    service.taskFile = answer;
    await expect(remove({ all: true, force: false })).resolves.toMatchObject({
      data: { serviceManagerClear: false, serviceRegistrationRetained: null },
    });
  },
);
it("warns about no task once Windows confirmed that it is gone", async () => {
  usePlatform("win32");
  let reads = 0;
  await expect(
    removeThen({ all: true, force: false }, () =>
      setWindowsDefinitionDepsForTests({
        queryTaskXml: async () =>
          (reads += 1) === 1
            ? { kind: "absent" }
            : { kind: "failed", reason: "Task Scheduler did not answer" },
        predictCli: async () => {
          throw new Error("no registration");
        },
        resolveCli: async () => {
          throw new Error("no registration");
        },
      }),
    ),
  ).resolves.toMatchObject({
    data: {
      serviceUninstalled: true,
      serviceRegistrationRetained: false,
      serviceWarning: null,
    },
  });
  expect(reads).toBe(1);
});
it("leaves the service unconfirmed when systemd stops answering after the removal", async () => {
  usePlatform("linux");
  const result = await removeThen(
    { all: true, force: false },
    () => (systemd = "offline"),
  );
  expect(result).toMatchObject({
    exitCode: 0,
    data: { serviceManagerClear: false, serviceRegistrationRetained: null },
  });
});
it.each(modes)(
  "removes a launchd job that failed to spawn, all=$all force=$force",
  async (args) => {
    usePlatform("darwin");
    macState = "spawn failed";
    await expect(remove(args)).resolves.toMatchObject({ exitCode: 0 });
    expect(existsSync(file)).toBe(false);
    expect(
      service.calls.some((call) => call.startsWith("launchctl bootout")),
    ).toBe(args.all);
  },
);
it.each(modes)(
  "names the login that can check the user service, all=$all force=$force",
  async (args) => {
    usePlatform("linux");
    systemd = "offline";
    await expect(remove(args)).rejects.toThrow(
      "Sign in to this computer as the user who installed Traycer",
    );
    expect(existsSync(file)).toBe(true);
    systemd = "not-found";
    await expect(remove(args)).resolves.toMatchObject({ exitCode: 0 });
    expect(existsSync(file)).toBe(false);
  },
);
it("waits for the same supervisor's next crash without transferring force to an unpublished child", async () => {
  usePlatform("linux");
  await start(true);
  if (!identity) throw new Error("Missing supervisor identity");
  service.onRequest.mockImplementationOnce(async () => {
    crash();
    expect(
      await crashBackoffRequest("production", identity, attempt).accept(),
    ).toBe(false);
  });
  await expect(remove({ all: true, force: true })).resolves.toMatchObject({
    exitCode: 0,
  });
  expect(service.onRequest).toHaveBeenCalledTimes(2);
});
it("does not ask again if a supervisor appears after Desktop preparation", async () => {
  usePlatform("linux");
  await start(true);
  await expect(
    remove({ all: true, force: false, requireStopped: true }),
  ).rejects.toThrow();
  expect(service.onRequest).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(true);
});
it("blocks an unverified Windows parent edge", async () => {
  usePlatform("win32");
  await start(true);
  parent = 0;
  await expect(remove({ all: true, force: true })).rejects.toThrow();
  expect(service.onRequest).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(true);
});
it("keeps a mask intact and explains how to lift it", async () => {
  usePlatform("linux");
  systemd = "masked";
  await expect(remove({ all: true, force: false })).rejects.toThrow(
    "systemctl --user unmask",
  );
  expect(service.calls.every((call) => call.endsWith("show"))).toBe(true);
});
it("asks to close a viewer without relaxing the Windows scan", async () => {
  usePlatform("win32");
  viewer = true;
  await expect(remove({ all: true, force: true })).rejects.toThrow("host log");
  expect(existsSync(file)).toBe(true);
});

it("only recommends a restart for the older Mac login item, then accepts a new supervisor", async () => {
  usePlatform("darwin");
  macState = "desktop";
  service.packaged = true;
  Object.defineProperty(process, "execPath", {
    value:
      "/Applications/Traycer.app/Contents/Resources/cli/darwin-arm64/traycer",
  });
  await start(false);
  await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
    data: {
      kind: "recovery",
      message: expect.stringContaining("restart this computer"),
    },
  });
  await expect(remove({ all: false, force: true })).rejects.toThrow(
    "restart this computer",
  );
  expect(service.onRequest).not.toHaveBeenCalled();
  expect(existsSync(hostStopIntentPath("production"))).toBe(false);
  await exit();
  macState = "";
  await start(true);
  await expect(remove({ all: true, force: false })).resolves.toMatchObject({
    exitCode: 0,
  });
  expect(existsSync(file)).toBe(false);
});
it.each([true, false])(
  "recovers an old CLI registration outside Traycer, all=%s",
  async (all) => {
    usePlatform("linux");
    await start(false);
    await expect(remove({ all, force: true })).rejects.toThrow(
      all ? "traycer host service uninstall" : "traycer host stop",
    );
    expect(service.onRequest).not.toHaveBeenCalled();
    expect(existsSync(hostStopIntentPath("production"))).toBe(false);
    const command = all
      ? serviceUninstallCommand
      : buildHostStopCommand({
          force: false,
          ifIdle: false,
          lifecycleOrigin: "terminal",
        });
    await expect(command(makeCtx())).resolves.toMatchObject({ exitCode: 0 });
    expect(
      service.calls.some((call) => call.includes(all ? "disable" : "stop")),
    ).toBe(true);
    expect(existsSync(file)).toBe(true);
    await expect(remove({ all, force: false })).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(existsSync(file)).toBe(false);
  },
);
it("a successor cannot answer a request made for an earlier supervisor", async () => {
  usePlatform("linux");
  await start(true);
  service.onRequest.mockImplementationOnce(async () => {
    await exit();
    expect(
      await crashBackoffRequest(
        "production",
        "linux:other 321",
        attempt,
      ).accept(),
    ).toBe(false);
    const stamp = new Date().toISOString();
    await writeSupervisorRecords("production", {
      record: {
        v: 1,
        pid: process.pid,
        cliVersion: "2.0.2",
        capabilities: [CRASH_REMOVAL_CAPABILITY],
        startedAt: stamp,
      },
      runState: {
        v: 1,
        supervisorPid: process.pid,
        supervisorStartIdentity: "linux:other 321",
        admission: "unattended",
        origin: null,
        adopted: false,
        lastPresence: null,
        updatedAt: stamp,
      },
    });
    service.running = true;
    crash();
  });
  await expect(remove({ all: true, force: true })).rejects.toThrow(
    "Try removing it again",
  );
  expect(existsSync(file)).toBe(true);
  expect(service.onRequest).toHaveBeenCalledOnce();
});
it.each([
  "waiting on admission",
  "an unpublished child",
  "exit without acknowledgement",
])(
  "expires with no generic stop and leaves the install for %s",
  async (state) => {
    usePlatform("linux");
    await start(true);
    vi.useFakeTimers({ toFake: ["Date"] });
    service.onRequest.mockImplementationOnce(async () => {
      if (state === "exit without acknowledgement") await exit();
      if (state === "an unpublished child")
        expect(
          await crashBackoffRequest(
            "production",
            identity ?? "",
            randomUUID(),
          ).accept(),
        ).toBe(false);
      vi.setSystemTime(Date.now() + 11000);
    });
    await expect(remove({ all: true, force: true })).rejects.toThrow(
      state === "exit without acknowledgement"
        ? "Couldn't confirm"
        : "traycer host service uninstall",
    );
    expect(existsSync(file)).toBe(true);
    expect(existsSync(hostStopIntentPath("production"))).toBe(false);
    expect(service.calls).toEqual([]);
  },
);

it("Settings accepts an idle failed launch and gives a login step for an unreachable manager", async () => {
  usePlatform("darwin");
  macState = "spawnfailed";
  await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
    data: { kind: "stopped" },
  });
  usePlatform("linux");
  systemd = "offline";
  await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
    data: {
      kind: "recovery",
      message: expect.stringContaining("login session"),
    },
  });
  expect(existsSync(file)).toBe(true);
});

it.each(["desktop", "dual"])(
  "does not promise a restart with an unrelated or idle Mac login item (%s)",
  async (state) => {
    usePlatform("darwin");
    macState = state;
    service.packaged = true;
    Object.defineProperty(process, "execPath", {
      value:
        state === "dual"
          ? "/Applications/Traycer.app/Contents/Resources/cli/darwin-arm64/traycer"
          : "/usr/local/bin/traycer",
    });
    await start(false);
    await expect(remove({ all: true, force: false })).rejects.toThrow(
      "traycer host service uninstall",
    );
  },
);

for (const os of ["linux", "win32"]) {
  it.each([true, false])(
    os + " checks which packaged CLI will run after login, same path=%s",
    async (same) => {
      usePlatform(os);
      service.packaged = true;
      const cli =
        os === "linux"
          ? "/opt/traycer"
          : join(cliInstallHomeDir("production"), "bin", "traycer.exe");
      Object.defineProperty(process, "execPath", {
        value: same ? cli : cli + ".other",
      });
      const label = serviceLabelFor("production");
      if (os === "linux") {
        const path = serviceManifestPath(label);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "[Service]\nExecStart=" + cli + " host start\n");
      } else {
        const sid = "S-1-5-21-1000-2000-3000-1001";
        setWindowsTaskUserSidReaderForTests(() => sid);
        setWindowsDefinitionDepsForTests({
          queryTaskXml: async () => ({
            kind: "xml",
            xml: `<Task><Principals><Principal id="Author"><UserId>${sid}</UserId></Principal></Principals><Actions Context="Author"><Exec><Command>${cli}</Command><Arguments>host start</Arguments></Exec></Actions></Task>`,
          }),
          predictCli: async () => {
            throw new Error("unexpected CLI prediction");
          },
          resolveCli: async () => {
            throw new Error("unexpected CLI installation");
          },
        });
      }
      await start(false);
      await expect(remove({ all: true, force: false })).rejects.toThrow(
        same ? "restart this computer" : "traycer host service uninstall",
      );
      expect(existsSync(file)).toBe(true);
    },
  );
}
for (const os of ["darwin", "win32"]) {
  it.each(["live", "unreadable", "stale"])(
    os + " checks the %s writer after acceptance before Desktop may deregister",
    async (state) => {
      usePlatform(os);
      await start(true);
      service.onRequest.mockImplementationOnce(async () => {
        await backoff();
        writeFileSync(
          join(root, "holder.json"),
          state === "unreadable"
            ? "{"
            : JSON.stringify({
                pid: state === "live" ? process.pid : 2147483647,
                processStartIdentity: null,
              }),
        );
      });
      const prepare = remove({
        all: false,
        force: false,
        prepareRemoval: true,
      });
      if (state === "stale")
        await expect(prepare).resolves.toMatchObject({
          data: { stopped: true },
        });
      else
        await expect(prepare).rejects.toMatchObject({
          code: "E_HOST_UNINSTALL_HOST_RUNNING",
        });
      await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
        data: { kind: state === "stale" ? "stopped" : "unknown" },
      });
      expect(existsSync(file)).toBe(true);
    },
  );
  it(
    os + " keeps files if a writer takes the root during deregistration",
    async () => {
      usePlatform(os);
      service.duringUnregister.mockImplementation(() =>
        writeFileSync(
          join(root, "holder.json"),
          JSON.stringify({ pid: process.pid }),
        ),
      );
      await expect(remove({ all: true, force: false })).rejects.toThrow();
      expect(service.duringUnregister).toHaveBeenCalledOnce();
      expect(existsSync(file)).toBe(true);
    },
  );
}
it("leaves a child published during the wait untouched even with force", async () => {
  usePlatform("linux");
  await start(true);
  service.onRequest.mockImplementationOnce(async () => {
    service.publishedPid = process.pid;
  });
  await expect(remove({ all: true, force: true })).rejects.toThrow(
    "Couldn't confirm",
  );
  expect(service.calls).toEqual([]);
  expect(existsSync(hostStopIntentPath("production"))).toBe(false);
  expect(existsSync(file)).toBe(true);
});
it("a supervisor cannot accept expired bytes for the correct attempt", async () => {
  usePlatform("linux");
  await start(true);
  vi.useFakeTimers({ toFake: ["Date"] });
  service.onRequest.mockImplementationOnce(async () => {
    vi.setSystemTime(Date.now() + 11000);
    const request = crashBackoffRequest("production", identity ?? "", attempt);
    expect(await request.accept()).toBe(false);
  });
  await expect(remove({ all: false, force: true })).rejects.toThrow(
    "traycer host stop",
  );
  expect(existsSync(file)).toBe(true);
});
it("a different nonce cannot prove acceptance even when the supervisor exits", async () => {
  usePlatform("linux");
  await start(true);
  service.onRequest.mockImplementationOnce(async () => {
    const path = join(root, "remove-during-backoff.json");
    const bytes = readFileSync(path, "utf8");
    writeFileSync(
      path + ".accepted",
      bytes.replace(/"nonce":"[^"]+"/, '"nonce":"' + randomUUID() + '"'),
    );
    await exit();
  });
  await expect(remove({ all: true, force: true })).rejects.toThrow(
    "Couldn't confirm",
  );
  expect(existsSync(file)).toBe(true);
});

it.each(["missing", "stale"])(
  "offers an explicit choice when the next Mac child hangs with a %s publication",
  async (publication) => {
    usePlatform("darwin");
    macState = "submitted";
    await start(true);
    if (publication === "stale") service.publishedPid = process.pid + 1;
    vi.useFakeTimers({ toFake: ["Date"] });
    service.onRequest.mockImplementation(async () => {
      // The previous crash is recorded, but its successor has not exited
      // or published. It cannot accept a request for that previous attempt.
      vi.setSystemTime(Date.now() + 11000);
    });
    await expect(
      remove({ all: false, force: publication === "stale" }),
    ).rejects.toThrow(
      /can't finish.*keep the service.*If you also want to remove the service.*outside Traycer.*'traycer host service uninstall'.*can end running work.*'traycer host uninstall --all'/,
    );
    await expect(remove({ all: true, force: false })).rejects.toThrow(
      "traycer host service uninstall",
    );
    expect(service.onRequest).toHaveBeenCalledTimes(2);
    expect(service.duringUnregister).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(true);
    vi.useRealTimers();
    await expect(serviceUninstallCommand(makeCtx())).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(
      service.calls.some(
        (call) =>
          call.startsWith("launchctl bootout ") && call.endsWith(".agent"),
      ),
    ).toBe(true);
    expect(existsSync(file)).toBe(true);
    await expect(remove({ all: true, force: false })).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(existsSync(file)).toBe(false);
  },
);

function scheduledJobs(
  issue: "agent" | "legacy" | "incomplete" | "failed" | "timeout" | "running",
) {
  const unloaded: string[] = [];
  service.runner.mockImplementation(async (command, args) => {
    if (command !== "launchctl") throw new Error("Expected launchctl");
    const target = args[1] ?? "";
    if (args[0] === "bootout") {
      unloaded.push(target);
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (unloaded.includes(target))
      return { exitCode: 113, stdout: "", stderr: "Could not find service" };
    if (target.endsWith(".agent"))
      return {
        exitCode: 0,
        stdout: submittedJob(
          target,
          "state = not running",
          issue === "legacy"
            ? "job state = exited"
            : "job state = spawn scheduled",
        ),
        stderr: "",
      };
    const report = submittedJob(
      target,
      issue === "running"
        ? "state = running"
        : issue === "agent"
          ? "state = exited"
          : "state = spawn scheduled",
      "job state = exited",
    );
    return {
      exitCode: issue === "failed" ? 1 : 0,
      stdout: issue === "incomplete" ? report.trimEnd().slice(0, -1) : report,
      stderr: "",
      ...(issue === "timeout" ? { timedOut: true as const } : {}),
    };
  });
  return unloaded;
}

it.each([...modes, { all: false, force: false, prepareRemoval: true }])(
  "offers a way out of a confirmed Mac schedule for %o",
  async (args) => {
    usePlatform("darwin");
    const unloaded = scheduledJobs(args.force ? "legacy" : "agent");
    const settings = "prepareRemoval" in args;
    const advice =
      settings || args.all
        ? "Traycer keeps crashing. Save your work and warn everyone first. In a terminal outside Traycer, run 'traycer host service uninstall'. This can end running work. " +
          (settings
            ? "Then try removing Traycer again."
            : "Then run 'traycer host uninstall --all'.")
        : "Traycer can't finish removal and keep the service while the host isn't responding. If you also want to remove the service, save your work and warn everyone first. In a terminal outside Traycer, run 'traycer host service uninstall'. This can end running work. Then run 'traycer host uninstall --all'.";
    if (settings) {
      await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
        data: { kind: "recovery", message: advice },
      });
    }
    await expect(remove(args)).rejects.toMatchObject({
      code: "E_HOST_UNINSTALL_HOST_RUNNING",
      message: advice,
      details: { removalAdvice: advice },
    });
    expect(unloaded).toEqual([]);
    expect(existsSync(file)).toBe(true);
    await expect(serviceUninstallCommand(makeCtx())).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(unloaded.map((target) => target.split("/").at(-1))).toEqual([
      "ai.traycer.host.agent",
      "ai.traycer.host",
    ]);
    expect(existsSync(file)).toBe(true);
    if (settings) {
      await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
        data: { kind: "stopped" },
      });
      await expect(remove(args)).resolves.toMatchObject({
        data: { stopped: true },
      });
    }
    await expect(
      remove({ all: true, force: false, requireStopped: settings }),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(existsSync(file)).toBe(false);
  },
);

it.each(["incomplete", "failed", "timeout", "running"] as const)(
  "withholds Mac schedule advice when the other job is %s",
  async (issue) => {
    usePlatform("darwin");
    const unloaded = scheduledJobs(issue);
    await expect(hostRemovalCheckCommand(makeCtx())).resolves.toMatchObject({
      data: { kind: "unknown" },
    });
    await expect(remove({ all: true, force: true })).rejects.toMatchObject({
      code: "E_SERVICE_CONTROL_FAILED",
    });
    expect(unloaded).toEqual([]);
    expect(existsSync(file)).toBe(true);
  },
);
