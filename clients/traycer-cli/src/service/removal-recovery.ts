import type { CrashRun } from "../host/crash-removal";
import {
  removalRestart,
  stalledRestart,
  stalledService,
} from "@traycer-clients/shared/host-lifecycle/removal-messages";
import type { Environment } from "../runner/environment";
import { isPackagedRun } from "../store/well-known-cli";
import { serviceLabelFor } from "./label";
import { linuxServiceRunsCurrentCli } from "./platforms/linux";
import { macLoginItemRunsBundledCli } from "./platforms/macos";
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
  if (settings && stalled) return stalledService;
  const command = full ? "traycer host service uninstall" : "traycer host stop";
  const retry = settings
    ? "Then try removing Traycer again."
    : full
      ? "Then run 'traycer host uninstall --all'."
      : "Then run 'traycer host uninstall'.";
  const advice = stalled
    ? "Traycer didn't stop within 10 seconds. Try removing it again. If that doesn't work, save your work"
    : "Traycer keeps crashing. Save your work";
  return `${advice} and warn everyone first. In a terminal outside Traycer, run '${command}'. This can end running work. ${retry}`;
}
