import type { CrashRun } from "../host/crash-removal";
import {
  removalRestart,
  stalledRestart,
  macServiceChoice,
  serviceRecovery,
} from "@traycer-clients/shared/host-lifecycle/removal-messages";
import type { Environment } from "../runner/environment";
import { isPackagedRun } from "../store/well-known-cli";
import { serviceLabelFor } from "./label";
import { linuxServiceRunsCurrentCli } from "./platforms/linux";
import {
  createMacosController,
  macLoginItemRunsBundledCli,
} from "./platforms/macos";
import { windowsServiceRunsCurrentCli } from "./platforms/windows";

async function restartPicksUpUpdate(
  environment: Environment,
  supervisor: CrashRun,
): Promise<boolean> {
  if (!(await isPackagedRun())) return false;
  const label = serviceLabelFor(environment);
  if (process.platform === "darwin")
    return macLoginItemRunsBundledCli(label, supervisor);
  if (process.platform === "linux") return linuxServiceRunsCurrentCli(label);
  return process.platform === "win32" && windowsServiceRunsCurrentCli(label);
}

export async function crashServiceRecovery(
  environment: Environment,
  supervisor: CrashRun,
  full: boolean,
  settings: boolean,
): Promise<string> {
  const stalled = supervisor.supported;
  if (await restartPicksUpUpdate(environment, supervisor).catch(() => false))
    return stalled ? stalledRestart : removalRestart;
  if (!full && process.platform === "darwin") {
    const status = await createMacosController(null)
      .status(serviceLabelFor(environment))
      .catch(() => null);
    // Desktop's stop needs a responding host. Removing the service also
    // unloads the login item, so leave that wider choice to the user.
    if (status?.state === "externally-managed") return macServiceChoice;
  }
  const recovery = settings
    ? serviceRecovery.settings
    : full
      ? serviceRecovery.full
      : serviceRecovery.plain;
  return stalled ? recovery.stalled : recovery.older;
}
