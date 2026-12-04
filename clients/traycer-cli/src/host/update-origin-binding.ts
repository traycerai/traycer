import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { Environment } from "../runner/environment";
import { serviceLabelFor } from "../service/label";
import { linuxServiceIsStartable } from "../service/platforms/linux";
import { macosServiceIsStartable } from "../service/platforms/macos";
import {
  readWindowsServiceTaskOwnership,
  windowsTaskXmlEnabledState,
} from "../service/platforms/windows";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import { findForegroundHostRun } from "./foreground-host-run";
import { readHostPidMetadata } from "./pid-metadata";

export interface UpdateResumeOrigin {
  readonly pid: number;
  readonly startIdentity: ProcessStartIdentity;
}

/** The process already serving this slot when a released channel child enters. */
export async function capturePublishedUpdateOrigin(
  environment: Environment,
): Promise<UpdateResumeOrigin | null> {
  const host = await readHostPidMetadata(environment);
  if (host === null || host.processStartIdentity === null) return null;
  const { pid, processStartIdentity: startIdentity } = host;
  return (await getPublishedProcessIdentityVerdict(pid, startIdentity)) ===
    "current"
    ? { pid, startIdentity }
    : null;
}

/** Called under the executor lock before a host-dispatched update claims an attempt. */
export async function checkUpdateOrigin(
  environment: Environment,
  origin: UpdateResumeOrigin,
): Promise<"eligible" | "origin-changed" | "service-unstartable"> {
  const host = await readHostPidMetadata(environment);
  if (
    host?.pid !== origin.pid ||
    host.processStartIdentity !== origin.startIdentity
  ) {
    return "origin-changed";
  }
  const foreground = await findForegroundHostRun(environment);
  // A run that cannot be told yet is not taken for a terminal run: the origin
  // then has to be startable by its registration, the stricter answer.
  const terminalHostPid =
    foreground === null || foreground === "in-motion"
      ? null
      : foreground.hostPid;
  const canStart =
    terminalHostPid === origin.pid ||
    (await hasStartableRegistration(environment).catch(() => false));
  const verdict = await getPublishedProcessIdentityVerdict(
    origin.pid,
    origin.startIdentity,
  );
  if (verdict !== "current") return "origin-changed";
  // A service probe can outlive the slot publication even while its old
  // process still exists. The published origin must still own the slot.
  const current = await readHostPidMetadata(environment);
  if (
    current?.pid !== origin.pid ||
    current.processStartIdentity !== origin.startIdentity
  ) {
    return "origin-changed";
  }
  return canStart ? "eligible" : "service-unstartable";
}

async function hasStartableRegistration(
  environment: Environment,
): Promise<boolean> {
  const label = serviceLabelFor(environment);
  switch (process.platform) {
    case "darwin":
      return macosServiceIsStartable(label);
    case "linux":
      return linuxServiceIsStartable(label);
    case "win32": {
      const ownership = await readWindowsServiceTaskOwnership(label);
      return (
        ownership.kind === "caller" &&
        windowsTaskXmlEnabledState(ownership.xml).kind === "enabled"
      );
    }
    default:
      return false;
  }
}
