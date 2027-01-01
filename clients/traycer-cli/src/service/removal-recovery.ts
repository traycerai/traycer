import type { Environment } from "../runner/environment";
import { isPackagedRun } from "../store/well-known-cli";
import { serviceLabelFor } from "./label";
import { linuxServiceRunsCurrentCli } from "./platforms/linux";
import {
  macLoginItemRunsBundledCli,
  readRegisteredCliInvocation,
} from "./platforms/macos";
import { windowsServiceRunsCurrentCli } from "./platforms/windows";

async function restartPicksUpUpdate(
  environment: Environment,
): Promise<boolean> {
  const label = serviceLabelFor(environment);
  if (
    process.platform === "darwin" &&
    (await macLoginItemRunsBundledCli(label))
  )
    return true;
  if (!(await isPackagedRun())) return false;
  if (process.platform === "linux") return linuxServiceRunsCurrentCli(label);
  if (process.platform === "win32") return windowsServiceRunsCurrentCli(label);
  const cli = await readRegisteredCliInvocation(label);
  return cli?.command === process.execPath && cli.args.length === 0;
}

export async function olderServiceRecovery(
  environment: Environment,
  full: boolean,
  settings: boolean,
): Promise<string> {
  if (await restartPicksUpUpdate(environment).catch(() => false))
    return "Traycer keeps crashing and can't be removed yet. Save your work, restart this computer, then try again.";
  const command = full ? "traycer host service uninstall" : "traycer host stop";
  const retry = settings
    ? "Then try removing Traycer again."
    : full
      ? "Then run 'traycer host uninstall --all'."
      : "Then run 'traycer host uninstall'.";
  return `Traycer keeps crashing. Save your work and warn everyone first. In a terminal outside Traycer, run '${command}'. This can end running work. ${retry}`;
}
