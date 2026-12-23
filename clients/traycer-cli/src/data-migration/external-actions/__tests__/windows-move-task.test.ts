import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MigrationCoordinatorLock } from "@traycer/protocol/config/data-migration-admission";
import {
  newMigrationId,
  type ExternalAction,
} from "@traycer/protocol/config/data-migration-contracts";
import {
  ProcessRunError,
  type RunResult,
} from "../../../service/process-runner";

const cli = vi.hoisted(() => ({
  path: "" as string | null,
  matches: true,
}));
vi.mock("../../../store/windows-cli-entry-image", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../store/windows-cli-entry-image")
    >();
  return {
    ...actual,
    windowsCliEntryImage: () =>
      cli.path === null ? null : { path: cli.path, sha256: "0" },
    windowsCliEntryImageMatches: async () => cli.matches,
  };
});
type Run = (command: string, args: readonly string[]) => Promise<RunResult>;
const runner = vi.hoisted(() => ({ run: null as Run | null }));
vi.mock("../../../service/process-runner", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../service/process-runner")>();
  return {
    ...actual,
    runCommand: (command: string, args: readonly string[]) => {
      if (runner.run === null) throw new Error("no scheduler installed");
      return runner.run(command, args);
    },
  };
});
vi.mock("../../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../logger")>();
  return { ...actual, createCliLogger: () => actual.noopLogger };
});

import { serviceLabelFor } from "../../../service/label";
import { windowsSystemPath } from "../../../service/windows-system-path";
import { config } from "../../../config";
import { windowsMoveTask } from "../windows-move-task";
import {
  planWindowsTaskQuiesce,
  setWindowsTaskActionDepsForTests,
} from "../windows-task-actions";
import {
  CALLER_SID,
  FakeTaskScheduler,
  hostTaskName,
  hostTaskXml,
  moveTaskName,
  OTHER_SID,
} from "./move-task-scheduler";

const SOURCE_ROOT = "C:\\Users\\alice\\.traycer";
const DESTINATION_ROOT = "D:\\Traycer data";
const CLI_IN_SOURCE = `${SOURCE_ROOT}\\cli\\bin\\traycer.exe`;
const CLI_IN_DESTINATION = `${DESTINATION_ROOT}\\cli\\bin\\traycer.exe`;

const id = newMigrationId();
let scheduler = new FakeTaskScheduler();
let bootstrapDir = "";

const launcher = (): string => join(bootstrapDir, `move-${id}.vbs`);

function heldLock(held: boolean): MigrationCoordinatorLock {
  return {
    incarnation: { pid: 1, startIdentity: "start", lockNonce: "nonce" },
    assertHeld: () => {
      if (!held) throw new Error("the lock is no longer held");
    },
    release: () => Promise.resolve(),
  };
}

function armWith(
  lock: MigrationCoordinatorLock,
  actions: readonly ExternalAction[],
  destinationRoot: string,
): Promise<void> {
  return windowsMoveTask.arm(lock, id, actions, {
    bootstrapDir,
    sourceRoot: SOURCE_ROOT,
    destinationRoot,
  });
}

const arm = (actions: readonly ExternalAction[]): Promise<void> =>
  armWith(heldLock(true), actions, DESTINATION_ROOT);

/** The launcher's bytes for the given statements. */
function script(lines: readonly string[]): Buffer {
  return Buffer.from(
    `\uFEFF${[
      "Option Explicit",
      "Dim shell, commandLine",
      'Set shell = CreateObject("WScript.Shell")',
      ...lines,
      "WScript.Quit shell.Run(commandLine, 0, True)",
      "",
    ].join("\r\n")}`,
    "utf16le",
  );
}

const commandLine = (path: string): string =>
  `commandLine = """${path}"" ""data"" ""recover"" ""--automatic"" ""${id}"""`;

const LAUNCHER_WITH_FALLBACK = (): Buffer =>
  script([
    commandLine(CLI_IN_SOURCE),
    "Dim files",
    'Set files = CreateObject("Scripting.FileSystemObject")',
    `If Not files.FileExists("${CLI_IN_SOURCE}") Then`,
    `  ${commandLine(CLI_IN_DESTINATION)}`,
    "End If",
  ]);

/** The ledger a plan records for the registered host task. */
async function quiesceActions(): Promise<readonly ExternalAction[]> {
  const plan = await planWindowsTaskQuiesce({
    labels: [serviceLabelFor(config.environment)],
  });
  expect(plan.blockers).toEqual([]);
  expect(plan.actions).toHaveLength(1);
  return plan.actions;
}

function moveXml(trigger: string, logonType: string, runLevel: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>Traycer</Author>
    <Description>Traycer data move recovery</Description>
  </RegistrationInfo>
  <Triggers>
${trigger}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${CALLER_SID}</UserId>
      <LogonType>${logonType}</LogonType>
      <RunLevel>${runLevel}</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <DisallowStartOnRemoteAppSession>false</DisallowStartOnRemoteAppSession>
    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${windowsSystemPath("wscript.exe")}</Command>
      <Arguments>&quot;//B&quot; &quot;//Nologo&quot; &quot;${launcher()}&quot;</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

const BOOT_TRIGGER = `    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>`;
const LOGON_TRIGGER = `    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${CALLER_SID}</UserId>
    </LogonTrigger>`;

const bootMove = (): string => moveXml(BOOT_TRIGGER, "S4U", "HighestAvailable");
const logonMove = (): string =>
  moveXml(LOGON_TRIGGER, "InteractiveToken", "LeastPrivilege");

const registered = (): string | undefined =>
  scheduler.tasks.get(moveTaskName(id));

beforeEach(async () => {
  bootstrapDir = await mkdtemp(join(tmpdir(), "traycer-move-task-"));
  cli.path = CLI_IN_SOURCE;
  cli.matches = true;
  scheduler = new FakeTaskScheduler();
  scheduler.install();
  runner.run = scheduler.run;
  setWindowsTaskActionDepsForTests(null);
});

afterEach(async () => {
  runner.run = null;
  scheduler.uninstall();
  await rm(bootstrapDir, { recursive: true, force: true });
});

describe("arming a move's recovery task", () => {
  it.each([
    ["a boot/S4U host task", "HighestAvailable" as const, bootMove],
    ["a logon/interactive host task", null, logonMove],
  ])(
    "registers the script host running the private launcher for %s",
    async (_name, mode, expected) => {
      scheduler.tasks.set(hostTaskName, hostTaskXml(mode));
      const actions = await quiesceActions();

      await arm(actions);

      expect(registered()).toBe(expected());
      expect(await readFile(launcher())).toEqual(LAUNCHER_WITH_FALLBACK());
      expect(scheduler.commands).toEqual([
        ["/Create", "/TN", moveTaskName(id), "/XML"],
      ]);
      // schtasks reads the definition as UTF-16 with its byte-order mark.
      expect(
        scheduler.createdBytes.map((bytes) => bytes.subarray(0, 2)),
      ).toEqual([Buffer.from([0xff, 0xfe])]);
    },
  );

  it("gives the launcher no fallback for an executable outside the moved folder", async () => {
    cli.path = "C:\\Program Files\\Traycer\\traycer.exe";

    await arm([]);

    expect(await readFile(launcher())).toEqual(
      script([commandLine("C:\\Program Files\\Traycer\\traycer.exe")]),
    );
  });

  it.each([
    ["boot", "HighestAvailable" as const, bootMove],
    ["logon", null, logonMove],
  ])(
    "follows the registered %s host task when the plan quiesces none",
    async (_name, mode, expected) => {
      scheduler.tasks.set(hostTaskName, hostTaskXml(mode));

      await arm([]);

      expect(registered()).toBe(expected());
    },
  );

  it("starts at logon for this account when no host task is registered", async () => {
    await arm([]);

    expect(registered()).toBe(logonMove());
  });

  it.each([
    ["with its task registered", true, []],
    [
      "that stopped before registration",
      false,
      [["/Create", "/TN", moveTaskName(id), "/XML"]],
    ],
  ])(
    "rewrites a different launcher on a resumed arm %s",
    async (_name, taskRegistered, commands) => {
      await arm([]);
      if (!taskRegistered) scheduler.tasks.delete(moveTaskName(id));
      await writeFile(launcher(), "an earlier launcher");
      scheduler.commands.length = 0;

      await arm([]);

      expect(await readFile(launcher())).toEqual(LAUNCHER_WITH_FALLBACK());
      expect(registered()).toBe(logonMove());
      expect(scheduler.commands).toEqual(commands);
    },
  );

  const CLI_UNUSABLE = "Run the move again using the installed Traycer CLI.";
  const GENERIC = "Windows could not prepare this move. Run the move again.";

  async function expectRefusal(
    attempt: Promise<void>,
    code: string,
    message: string,
  ): Promise<void> {
    await expect(attempt).rejects.toMatchObject({
      reason: "blocked",
      blockers: [{ code, message }],
    });
    expect(registered()).toBeUndefined();
  }

  it.each([
    [
      "the running executable cannot be identified",
      () => {
        cli.path = null;
      },
    ],
    [
      "the executable changed since it started",
      () => {
        cli.matches = false;
      },
    ],
  ])("says the CLI cannot be used when %s", async (_name, arrange) => {
    arrange();

    await expectRefusal(arm([]), "move-task-cli-unavailable", CLI_UNUSABLE);
    expect(existsSync(launcher())).toBe(false);
  });

  it("asks for another destination when its path contains %", async () => {
    await expectRefusal(
      armWith(heldLock(true), [], "D:\\100% data"),
      "move-launcher-path-unsupported",
      "Paths containing % can't be used in a move. Choose a destination folder without % in its path.",
    );
    expect(existsSync(launcher())).toBe(false);
  });

  it("names Traycer's own path when it contains %", async () => {
    cli.path = "C:\\%TEMP%\\traycer.exe";

    await expectRefusal(
      arm([]),
      "move-launcher-path-unsupported",
      "Paths containing % can't be used in a move. Traycer's path C:\\%TEMP% contains %.",
    );
    expect(existsSync(launcher())).toBe(false);
  });

  it("says there is no fix when the way Traycer starts cannot be copied", async () => {
    scheduler.tasks.set(
      hostTaskName,
      hostTaskXml(null).replaceAll("LogonTrigger", "TimeTrigger"),
    );

    await expectRefusal(
      arm([]),
      "move-task-host-unrecognized",
      "Traycer starts on this computer in a way the move cannot copy. The move was not started and nothing changed; there is no fix for this from Traycer.",
    );
    expect(existsSync(launcher())).toBe(false);
  });

  it("says only to run the move again when reading how Traycer starts merely failed", async () => {
    scheduler.tasks.set(hostTaskName, hostTaskXml(null));
    scheduler.unreadable.add(hostTaskName);

    await expectRefusal(arm([]), "move-task-arm-failed", GENERIC);
    expect(existsSync(launcher())).toBe(false);
    expect(scheduler.commands).toEqual([]);
  });

  // The host task keeps an exception for a released CLI's logon action; a
  // move task has none.
  const redirected = (): string => logonMove().replace("//B", "//X");

  it("never overwrites this account's same-named task that runs something else", async () => {
    scheduler.tasks.set(moveTaskName(id), redirected());

    await expect(arm([])).rejects.toMatchObject({
      reason: "blocked",
      blockers: [{ code: "move-task-arm-failed", message: GENERIC }],
    });
    expect(registered()).toBe(redirected());
    expect(existsSync(launcher())).toBe(false);
    expect(scheduler.commands).toEqual([]);
  });

  it("never overwrites such a task that appears while the arm is under way", async () => {
    const lock: MigrationCoordinatorLock = {
      ...heldLock(true),
      // The arm checks its lock after it has seen no task and before it creates one.
      assertHeld: () => {
        scheduler.tasks.set(moveTaskName(id), redirected());
      },
    };

    await expect(armWith(lock, [], DESTINATION_ROOT)).rejects.toMatchObject({
      blockers: [{ code: "move-task-arm-failed", message: GENERIC }],
    });
    expect(registered()).toBe(redirected());
    expect(scheduler.commands).toEqual([]);
  });

  it("asks for an administrator terminal when Windows denies a permission", async () => {
    runner.run = async (command, args) => {
      throw new ProcessRunError(
        "schtasks exited with code 1",
        command,
        args,
        1,
        "",
        "ERROR: Access is denied.",
      );
    };

    await expectRefusal(
      arm([]),
      "move-task-arm-failed",
      "Windows denied a permission the move needs. Run the move again from an administrator terminal.",
    );
  });

  it.each([
    [
      "Windows refuses the registration",
      async () => {
        scheduler.refuse = "/Create";
        return heldLock(true);
      },
    ],
    [
      "the launcher cannot be written",
      async () => {
        // A folder in the launcher's place refuses the rename onto it.
        await mkdir(join(launcher(), "occupied"), { recursive: true });
        return heldLock(true);
      },
    ],
    ["the coordinator lock is lost", async () => heldLock(false)],
  ])("says only to run the move again when %s", async (_name, arrange) => {
    const lock = await arrange();

    await expectRefusal(
      armWith(lock, [], DESTINATION_ROOT),
      "move-task-arm-failed",
      GENERIC,
    );
  });
});

describe("removing a move's recovery task", () => {
  const remove = (held: boolean): Promise<void> =>
    windowsMoveTask.remove(heldLock(held), id, bootstrapDir);

  beforeEach(async () => {
    await arm([]);
    scheduler.commands.length = 0;
  });

  it("deletes exactly this move's task, then its launcher, and leaves every other", async () => {
    const later = moveTaskName(newMigrationId());
    scheduler.tasks.set(later, "<Task/>");
    scheduler.tasks.set(hostTaskName, hostTaskXml(null));
    const launcherAtDelete: boolean[] = [];
    scheduler.onVerb = () => {
      launcherAtDelete.push(existsSync(launcher()));
    };

    await remove(true);

    expect(scheduler.commands).toEqual([
      ["/Delete", "/TN", moveTaskName(id), "/F"],
    ]);
    expect(launcherAtDelete).toEqual([true]);
    expect(existsSync(launcher())).toBe(false);
    expect([...scheduler.tasks.keys()]).toEqual([later, hostTaskName]);
    expect(await windowsMoveTask.exists(id, bootstrapDir)).toBe(false);
  });

  it("removes the launcher of a task that is already gone", async () => {
    scheduler.tasks.delete(moveTaskName(id));

    await remove(true);

    expect(scheduler.commands).toEqual([]);
    expect(existsSync(launcher())).toBe(false);
  });

  it("removes the launcher when a failed deletion left no task behind", async () => {
    runner.run = async () => {
      scheduler.tasks.delete(moveTaskName(id));
      throw new Error("the reply was lost");
    };

    await remove(true);

    expect(existsSync(launcher())).toBe(false);
  });

  it.each([
    [
      "the task is still there",
      "blocked",
      "move-task-delete-failed",
      () => undefined,
    ],
    [
      "the task cannot be read back",
      "conflict",
      "move-task-unrecognized",
      () => {
        scheduler.unreadable.add(moveTaskName(id));
      },
    ],
    [
      "a different action is found under the name",
      "conflict",
      "move-task-unrecognized",
      () => {
        scheduler.tasks.set(
          moveTaskName(id),
          logonMove().replace("//B", "//X"),
        );
      },
    ],
  ])(
    "keeps the launcher when the delete's reply is lost and %s",
    async (_name, reason, code, after) => {
      runner.run = async () => {
        after();
        throw new Error("the reply was lost");
      };

      await expect(remove(true)).rejects.toMatchObject({
        reason,
        blockers: [{ code }],
      });
      expect(await readFile(launcher())).toEqual(LAUNCHER_WITH_FALLBACK());
    },
  );

  it.each([
    ["without the coordinator lock", false, () => undefined],
    [
      "when Windows refuses the deletion",
      true,
      () => {
        scheduler.refuse = "/Delete";
      },
    ],
  ])("keeps the task and launcher %s", async (_name, held, arrange) => {
    arrange();

    await expect(remove(held)).rejects.toMatchObject({
      reason: "blocked",
      blockers: [{ code: "move-task-delete-failed" }],
    });
    expect(registered()).toBe(logonMove());
    expect(await readFile(launcher())).toEqual(LAUNCHER_WITH_FALLBACK());
  });

  it.each([
    [
      "belongs to another account",
      () => logonMove().replaceAll(CALLER_SID, OTHER_SID),
    ],
    ["runs something else", () => logonMove().replace("//B", "//X")],
  ])("never touches a same-named task that %s", async (_name, other) => {
    const xml = other();
    scheduler.tasks.set(moveTaskName(id), xml);

    await expect(remove(true)).rejects.toMatchObject({
      reason: "conflict",
      blockers: [
        {
          code: "move-task-unrecognized",
          message:
            "Traycer could not check this move's Windows settings. Run `traycer data recover`.",
        },
      ],
    });
    expect(scheduler.commands).toEqual([]);
    expect(registered()).toBe(xml);
    expect(existsSync(launcher())).toBe(true);
  });
});

it("removes the launcher left by an arm that stopped before registration", async () => {
  scheduler.refuse = "/Create";
  await expect(arm([])).rejects.toMatchObject({
    reason: "blocked",
    blockers: [{ code: "move-task-arm-failed" }],
  });
  expect(registered()).toBeUndefined();
  expect(await readFile(launcher())).toEqual(LAUNCHER_WITH_FALLBACK());
  scheduler.commands.length = 0;

  await windowsMoveTask.remove(heldLock(true), id, bootstrapDir);

  expect(scheduler.commands).toEqual([]);
  expect(existsSync(launcher())).toBe(false);
});
