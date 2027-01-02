import {
  activeSinceAnotherBoot,
  readUpdateAttemptRecord,
  type HostUpdateAttemptRecord,
} from "@traycer-clients/shared/host-update";
import { restoreInstallFromAside } from "../installer/restore-install";
import { purgeHostStage } from "../installer/stage-reconcile";
import type { ILogger } from "../logger";
import type { Environment } from "../runner/environment";
import { hostHomeDir } from "../store/paths";
import {
  readSupervisorRelaunchInstalledIdentity,
  requireCliUpdateMutationCapability,
  withCliUpdateContender,
  type WithCliUpdateContenderOptions,
} from "./update-contender";

// What a machine leaves on its disk when it goes down in the middle of an
// update. Both steps ask the record's boot, never its age, and ask again under
// the locks: an updater of this boot may have taken the record over meanwhile.

/**
 * Gives the machine a whole install again when it went down while the update
 * was swapping `install/`. For the supervisor, before it resolves what to
 * start: nothing else runs yet that could do it.
 *
 * An intact install is left alone without asking for a lock. Whoever started
 * this supervisor may hold them and be waiting for it.
 */
export async function restoreInstallOfCutOffUpdate(
  environment: Environment,
  logger: ILogger,
): Promise<void> {
  await overCutOffUpdate(
    environment,
    "host-start-restore-install",
    async (record) =>
      record.phase === "applying" && !(await installIsIntact(environment)),
    async (record, verifyMutationCapability) => {
      const restore = await restoreInstallFromAside(
        environment,
        verifyMutationCapability,
        "newest-whole",
      );
      const { targetVersion } = record;
      switch (restore.kind) {
        case "restored":
          logger.info(
            "Host start put the previous install back: the machine went down while an update was replacing it",
            {
              environment,
              version: restore.version,
              replacedVersion: restore.replacedVersion,
              targetVersion,
            },
          );
          return;
        case "unread":
          logger.warn(
            "Host start moved no install: the machine went down while an update was replacing it, and a file in it could not be read",
            { environment, targetVersion },
          );
          return;
        case "no-aside":
        case "held":
        case "none-usable":
          logger.warn(
            "Host start found no usable install: the machine went down while an update was replacing it",
            { environment, targetVersion },
          );
          return;
        case "intact":
          return;
      }
    },
  );
}

/**
 * Drops what the cut-off update had staged, so that the next one downloads it
 * again. A stage is checked by its executable only, and the boot may have cost
 * the files beside it their bytes.
 */
export async function dropStageOfCutOffUpdate(
  environment: Environment,
): Promise<void> {
  await overCutOffUpdate(
    environment,
    "host-update-drop-stage",
    async () => true,
    async (_record, verifyMutationCapability) => {
      await purgeHostStage(environment, null, verifyMutationCapability);
    },
  );
}

async function installIsIntact(environment: Environment): Promise<boolean> {
  try {
    const installed =
      await readSupervisorRelaunchInstalledIdentity(environment);
    return installed !== null && (await installed.executableMatches());
  } catch {
    return false;
  }
}

async function overCutOffUpdate(
  environment: Environment,
  reason: string,
  isNeeded: (record: HostUpdateAttemptRecord) => Promise<boolean>,
  run: (
    record: HostUpdateAttemptRecord,
    verifyMutationCapability: () => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  const cutOff = async (): Promise<HostUpdateAttemptRecord | null> => {
    const read = await readUpdateAttemptRecord(hostHomeDir(environment));
    if (read.kind !== "valid") return null;
    if (!(await activeSinceAnotherBoot(read.value))) return null;
    return (await isNeeded(read.value)) ? read.value : null;
  };
  if ((await cutOff()) === null) return;
  const options: WithCliUpdateContenderOptions = {
    environment,
    reason,
    waitMs: 30_000,
    pollIntervalMs: 100,
    admission: "recovery-maintenance",
  };
  await withCliUpdateContender(options, async (capability) => {
    const record = await cutOff();
    if (record === null) return;
    await run(record, () =>
      requireCliUpdateMutationCapability(capability, options),
    );
  });
}
