import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import type { MigrationCoordinatorLock } from "@traycer/protocol/config/data-migration-admission";
import type {
  ExternalAction,
  MigrationId,
} from "@traycer/protocol/config/data-migration-contracts";
import { config } from "../../config";
import { serviceLabelFor, windowsTaskName } from "../../service/label";
import {
  buildWindowsMoveLauncherBytes,
  buildWindowsMoveTaskXml,
  buildWindowsTaskActionForLauncher,
  parseWindowsTaskExecAction,
  resolveScheduledTaskUserId,
  windowsFailureClass,
  windowsTaskRelocationDeps,
} from "../../service/platforms/windows";
import { taskDefinitionWithoutComments } from "../../service/platforms/windows-task-definition";
import {
  gateWindowsTaskVerb,
  parseTaskPrincipalUserId,
  readWindowsTaskOwnership,
  taskUsesInteractiveLogon,
  taskUsesUnattendedRegistration,
  type WindowsMoveTaskTarget,
  type WindowsTaskVerbRunner,
} from "../../service/platforms/windows-task-gate";
import { WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS } from "../../service/spawn-edge-bounds";
import { runCommand } from "../../service/process-runner";
import {
  windowsCliEntryImage,
  windowsCliEntryImageMatches,
} from "../../store/windows-cli-entry-image";
import { EngineStop, stopWith } from "../engine/engine-types";
import { rebaseRootPath, samePath } from "./ledger";
import {
  type DataRootPair,
  windowsTaskInverseSchema,
} from "./windows-task-actions";

export interface MoveTask {
  arm(
    lock: MigrationCoordinatorLock,
    id: MigrationId,
    actions: readonly ExternalAction[],
    placement: MoveTaskPlacement,
  ): Promise<void>;
  exists(id: MigrationId, bootstrapDir: string): Promise<boolean>;
  remove(
    lock: MigrationCoordinatorLock,
    id: MigrationId,
    bootstrapDir: string,
  ): Promise<void>;
}

type MoveTaskPlacement = DataRootPair & {
  readonly bootstrapDir: string;
};

const TASK_COMMAND_OPTIONS = {
  env: undefined,
  cwd: undefined,
  timeoutMs: WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS,
  tolerateNonZeroExit: false,
};

function launcherPath(bootstrapDir: string, id: MigrationId): string {
  return join(bootstrapDir, `move-${id}.vbs`);
}

function moveTaskTarget(
  id: MigrationId,
  launcher: string,
): WindowsMoveTaskTarget {
  const expected = buildWindowsTaskActionForLauncher(launcher);
  return {
    migrationId: id,
    recognizesAction: (xml) => {
      const action = parseWindowsTaskExecAction(xml);
      return Promise.resolve(
        action !== null &&
          samePath(action.command, expected.command, "win32") &&
          action.argumentsLine === expected.argumentsLine,
      );
    },
  };
}

function unrecognizedMoveTask(id: MigrationId): EngineStop {
  return stopWith(
    "conflict",
    "move-task-unrecognized",
    id,
    "Traycer could not check this move's Windows settings. Run `traycer data recover`.",
  );
}

function runWithCoordinatorLock(
  lock: MigrationCoordinatorLock,
): WindowsTaskVerbRunner {
  return (command, args, options) => {
    lock.assertHeld();
    return runCommand(command, args, options);
  };
}

async function recoveryTaskXml(
  launcher: string,
  id: MigrationId,
  actions: readonly ExternalAction[],
): Promise<string> {
  const definitions = actions.flatMap((action) => {
    const inverse = windowsTaskInverseSchema.safeParse(action.inverse);
    return inverse.success ? [inverse.data.xml] : [];
  });
  // A boot task can recover before anyone logs in when both kinds are registered.
  let host = definitions.find(taskUsesUnattendedRegistration) ?? definitions[0];
  if (host === undefined) {
    const current = await readWindowsTaskOwnership(
      windowsTaskName(serviceLabelFor(config.environment)),
      windowsTaskRelocationDeps().ownership,
    );
    if (current.kind === "caller") host = current.xml;
    if (current.kind === "not-owned" && current.reason !== "other-owner") {
      if (current.probe === "definition-read-failed")
        throw new Error("Could not read how Traycer starts");
      throw cannotCopyStartup(id);
    }
  }
  const userId =
    host === undefined
      ? resolveScheduledTaskUserId()
      : parseTaskPrincipalUserId(host);
  const definition =
    host === undefined ? "" : (taskDefinitionWithoutComments(host) ?? "");
  const startsAtBoot =
    /<BootTrigger(?=[\s>])/u.test(definition) &&
    /<LogonType>\s*S4U\s*<\/LogonType>/u.test(definition);
  const startsAtLogon =
    /<LogonTrigger(?=[\s>])/u.test(definition) &&
    taskUsesInteractiveLogon(definition);
  if (
    userId === null ||
    (host !== undefined && !startsAtBoot && !startsAtLogon)
  ) {
    throw cannotCopyStartup(id);
  }
  return buildWindowsMoveTaskXml({
    launcher,
    userId,
    startsAtBoot,
    runLevel: /<RunLevel>\s*HighestAvailable\s*<\/RunLevel>/u.test(definition)
      ? "HighestAvailable"
      : "LeastPrivilege",
  });
}

function cannotCopyStartup(id: MigrationId): EngineStop {
  return stopWith(
    "blocked",
    "move-task-host-unrecognized",
    id,
    "Traycer starts on this computer in a way the move cannot copy. The move was not started and nothing changed; there is no fix for this from Traycer.",
  );
}

export const windowsMoveTask: MoveTask = {
  arm: async (lock, id, actions, placement) => {
    const { bootstrapDir, sourceRoot, destinationRoot } = placement;
    const image = windowsCliEntryImage();
    if (image === null || !(await windowsCliEntryImageMatches(image.path))) {
      throw stopWith(
        "blocked",
        "move-task-cli-unavailable",
        id,
        "Run the move again using the installed Traycer CLI.",
      );
    }
    const launcher = launcherPath(bootstrapDir, id);
    const fallback = rebaseRootPath(
      image.path,
      sourceRoot,
      destinationRoot,
      "win32",
    );
    if (destinationRoot.includes("%")) {
      throw stopWith(
        "blocked",
        "move-launcher-path-unsupported",
        id,
        "Paths containing % can't be used in a move. Choose a destination folder without % in its path.",
      );
    }
    const ownFolder = [bootstrapDir, win32.dirname(image.path)].find((path) =>
      path.includes("%"),
    );
    const ownPath = ownFolder ?? (image.path.includes("%") ? image.path : null);
    if (ownPath !== null) {
      throw stopWith(
        "blocked",
        "move-launcher-path-unsupported",
        id,
        `Paths containing % can't be used in a move. Traycer's path ${ownPath} contains %.`,
      );
    }

    let temp: string | null = null;
    try {
      const create = await gateWindowsTaskVerb(
        moveTaskTarget(id, launcher),
        "create",
        windowsTaskRelocationDeps().ownership,
      );
      if (create.kind === "not-owned") throw create.error;
      const xml =
        create.task.kind === "absent"
          ? await recoveryTaskXml(launcher, id, actions)
          : null;
      lock.assertHeld();
      await writeFileAtomic(
        launcher,
        buildWindowsMoveLauncherBytes(image.path, fallback, id),
      );
      if (xml === null) return;
      await create.exec(
        runWithCoordinatorLock(lock),
        async (task) => {
          temp ??= await mkdtemp(join(tmpdir(), "traycer-move-"));
          const path = join(temp, "recovery.xml");
          const definition = task.kind === "caller" ? task.xml : xml;
          await writeFile(path, Buffer.from(`\uFEFF${definition}`, "utf16le"));
          return path;
        },
        TASK_COMMAND_OPTIONS,
      );
    } catch (error) {
      if (
        error instanceof EngineStop &&
        error.blockers[0]?.code === "move-task-host-unrecognized"
      )
        throw error;
      throw stopWith(
        "blocked",
        "move-task-arm-failed",
        id,
        windowsFailureClass(error) === "access-denied"
          ? "Windows denied a permission the move needs. Run the move again from an administrator terminal."
          : "Windows could not prepare this move. Run the move again.",
      );
    } finally {
      if (temp !== null)
        await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    }
  },
  exists: async (id, bootstrapDir) => {
    const read = await gateWindowsTaskVerb(
      moveTaskTarget(id, launcherPath(bootstrapDir, id)),
      "delete",
      windowsTaskRelocationDeps().ownership,
    );
    if (read.kind === "not-owned") throw unrecognizedMoveTask(id);
    return read.task.kind === "caller";
  },
  remove: async (lock, id, bootstrapDir) => {
    const launcher = launcherPath(bootstrapDir, id);
    const target = moveTaskTarget(id, launcher);
    const deps = windowsTaskRelocationDeps().ownership;
    try {
      const remove = await gateWindowsTaskVerb(target, "delete", deps);
      if (remove.kind === "not-owned") throw unrecognizedMoveTask(id);
      if (remove.task.kind === "caller") {
        try {
          await remove.exec(runWithCoordinatorLock(lock), TASK_COMMAND_OPTIONS);
        } catch (error) {
          const after = await gateWindowsTaskVerb(target, "delete", deps);
          if (after.kind === "not-owned") throw unrecognizedMoveTask(id);
          if (after.task.kind !== "absent") throw error;
        }
      }
      lock.assertHeld();
      await rm(launcher, { force: true });
    } catch (error) {
      if (error instanceof EngineStop) throw error;
      throw stopWith(
        "blocked",
        "move-task-delete-failed",
        id,
        "Traycer could not remove what this move left in Windows. Run `traycer data recover` from an administrator terminal.",
      );
    }
  },
};
